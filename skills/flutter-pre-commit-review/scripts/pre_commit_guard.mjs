#!/usr/bin/env node
/**
 * Layer 1 Deterministic Pre-Commit Guard (P0 / P1 only) for Flutter/Dart.
 * Zero external npm dependencies (requires Node.js >= 22).
 *
 * Usage:
 *   flr-review [commit-or-path]        # Default: auto-detect base branch (all branch commits + uncommitted); or scan a commit/PR/path
 *   flr-review --uncommitted           # Scan uncommitted workspace only (staged + unstaged + untracked vs HEAD)
 *   flr-review --staged                # Scan staged index only
 *   flr-review --base <ref> [--head H] # Scan branch/PR range against base ref
 *   flr-review --repo <dir>            # Target repository working directory
 *   flr-review --json                  # Structured JSON output for Agent Skills
 *   flr-review --with-repo-checks      # Force running repo/local extra_checks.sh on current workspace
 *   flr-review --no-repo-checks        # Skip optional repo-local extra scripts
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

const GENERATED_PATTERNS = [
  /\.g\.dart$/i,
  /\.freezed\.dart$/i,
  /\.gen\.dart$/i,
  /(?:^|\/)generated\//i,
  /(?:^|\/)gen\//i,
  /(?:^|\/)third_party\//i,
  /(?:^|\/)build\//i,
  /(?:^|\/)\.dart_tool\//i,
];

const ALLOWLIST_PATTERN = /(allowlist|baseline)\.(txt|tsv|json|ya?ml)$/i;

const isLibPath = (p) => /(?:^|\/)lib\//.test(p);
const isTestPath = (p) => /(?:^|\/)(?:test|integration_test)\//.test(p) || p.endsWith('_test.dart');
const isAssetsPath = (p) => /(?:^|\/)assets\//.test(p);

const HIGH_RISK_L3_PATTERNS = [
  /(?:^|\/)core\/network\//i,
  /(?:^|\/)core\/storage\/database\//i,
  /(?:^|\/)core\/services\//i,
  /(?<![a-z])(?:payment|pay|checkout|wallet|iap|billing|balance|deposit|withdraw|recharge)(?![a-z])/i,
  /(?<![a-z])(?:auth|token|login|session)(?![a-z])/i,
  /(?<![a-z])(?:live|rtc|webrtc|surface|player|audio|video_session)(?![a-z])/i,
  /(?:^|\/)uikit\/uikit\.dart$/i,
  /(?:^|\/)\.cnb\.yml$/i,
  /(?:^|\/)\.github\/workflows\//i,
  /(?:^|\/)scripts\//i,
  /(?:^|\/)tool\//i,
  /(?:^|\/)pubspec\.yaml$/i,
  ALLOWLIST_PATTERN,
];

const DOMAIN_PATH_RULES = [
  { domain: 'ASYNC', pattern: /(?<![a-z])(?:controller|notifier|provider|cubit|bloc|pagination|feed|list|search|collection|repository)(?![a-z])/i },
  { domain: 'RIV', pattern: /(?:provider|notifier|controller|page|widget|sheet|view)\.dart$/i },
  { domain: 'MEDIA', pattern: /(?<![a-z])(?:live|video|drama|player|audio|surface|webrtc|rtc|camera|scanner|effect|pag|vap)(?![a-z])/i },
  { domain: 'PAY_AUTH', pattern: /(?<![a-z])(?:pay|payment|order|checkout|wallet|recharge|deposit|withdraw|iap|balance|auth|token|login|account|security|privacy)(?![a-z])/i },
  { domain: 'DATA', pattern: /(?:\/data\/|\/domain\/|(?<![a-z])(?:dto|dtos|mapper|model|models|repository|datasource|database|drift|cache|api)(?![a-z]))/i },
  { domain: 'UI', pattern: /(?:\/widgets\/|\/pages\/|(?<![a-z])(?:uikit|sheet|dialog|drawer|theme|token|tokens|style)(?![a-z]))/i },
  { domain: 'PLATFORM', pattern: /(?:^|\/)(?:android|ios|web|macos|windows|linux)\//i },
  { domain: 'TEST', pattern: /(?:^|\/)(?:test|integration_test)\/|_test\.dart$/i },
];

export const isGeneratedPath = (p) => GENERATED_PATTERNS.some((re) => re.test(p.replaceAll('\\', '/')));

export const isNonLogicDocPath = (p) => {
  const n = p.replaceAll('\\', '/');
  return /\.(md|txt|rst|arb|png|jpg|jpeg|webp|svg|gif|ico|json)$/i.test(n) && !ALLOWLIST_PATTERN.test(n) && !/package\.json$/i.test(n);
};

export const runGit = (args, cwd) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });

export const tryGit = (args, cwd) => {
  try {
    return runGit(args, cwd).trim();
  } catch {
    return null;
  }
};

function unquoteGitPath(rawPath) {
  let target = rawPath.trim();
  if (target.startsWith('"') && target.endsWith('"') && target.length >= 2) {
    const inner = target.slice(1, -1);
    const bytes = [];
    for (let i = 0; i < inner.length; i += 1) {
      if (inner[i] === '\\' && i + 1 < inner.length) {
        const oct = /^[0-7]{3}/.exec(inner.slice(i + 1));
        if (oct) {
          bytes.push(Number.parseInt(oct[0], 8));
          i += 3;
          continue;
        }
        const esc = inner[i + 1];
        const map = { n: 10, r: 13, t: 9, '\\': 92, '"': 34 };
        bytes.push(map[esc] ?? esc.charCodeAt(0));
        i += 1;
      } else {
        bytes.push(...Buffer.from(inner[i], 'utf8'));
      }
    }
    target = Buffer.from(bytes).toString('utf8');
  }
  return target.startsWith('b/') ? target.slice(2) : target;
}

export function parseUnifiedDiffAddedLines(diffText) {
  const files = [];
  let current = null;
  let lineNum = 0;

  for (const raw of diffText.split(/\r?\n/)) {
    if (raw.startsWith('diff --git ')) {
      current = null;
    } else if (raw.startsWith('+++ ')) {
      const target = raw.slice(4).trim();
      current = target === '/dev/null' ? null : { filePath: unquoteGitPath(target), addedLines: new Map() };
      if (current) files.push(current);
    } else if (current) {
      const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
      if (hunk) {
        lineNum = Number.parseInt(hunk[1], 10);
      } else if (raw.startsWith('\\')) {
        // e.g. "\ No newline at end of file" does not advance new-file line counter
        continue;
      } else if (raw.startsWith('+') && !raw.startsWith('+++')) {
        current.addedLines.set(lineNum++, raw.slice(1));
      } else if (!raw.startsWith('-')) {
        lineNum += 1;
      }
    }
  }
  return files;
}

function stripLineComment(line) {
  let quote = '';
  let escaped = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (!quote && ch === '/' && line[i + 1] === '/') return line.slice(0, i);
    if (quote) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === quote) quote = '';
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    }
  }
  return line;
}

const stripStringsAndComments = (line) =>
  stripLineComment(line).replace(/'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"/g, '""');

const hasInlineSuppression = (lines, idx, ruleId) => {
  const re = new RegExp(`flr-ignore:\\s*${ruleId}\\s+\\S+`, 'i');
  return re.test(lines[idx] ?? '') || re.test(lines[idx - 1] ?? '');
};

function findBlockEnd(lines, startIdx, openCol) {
  let depth = 0;
  for (let j = startIdx; j < lines.length; j += 1) {
    const t = stripStringsAndComments(lines[j]);
    for (let c = j === startIdx ? openCol : 0; c < t.length; c += 1) {
      if (t[c] === '{') depth += 1;
      else if (t[c] === '}') depth -= 1;
    }
    if (depth <= 0) return j;
  }
  return lines.length - 1;
}

function walkMatchedBlocks(lines, addedLines, headerRe, onBlock) {
  for (let i = 0; i < lines.length; i += 1) {
    const clean = stripStringsAndComments(lines[i]);
    const match = headerRe.exec(clean);
    if (!match) continue;
    const openCol = clean.indexOf('{', match.index);
    if (openCol < 0) continue;
    const endIdx = findBlockEnd(lines, i, openCol);
    let hasAdded = false;
    for (let k = i; k <= endIdx; k += 1) {
      if (addedLines.has(k + 1)) {
        hasAdded = true;
        break;
      }
    }
    if (hasAdded) onBlock({ startIdx: i, endIdx, match });
  }
}

function extractBraceBody(lines, startIdx, openCol) {
  let depth = 0;
  let started = false;
  const chunks = [];
  for (let i = startIdx; i < Math.min(lines.length, startIdx + 30); i += 1) {
    const t = stripStringsAndComments(lines[i]);
    for (let c = i === startIdx ? Math.max(0, openCol) : 0; c < t.length; c += 1) {
      if (t[c] === '{') {
        depth += 1;
        if (!started) {
          started = true;
          continue;
        }
      } else if (t[c] === '}') {
        depth -= 1;
        if (started && depth === 0) return chunks.join('');
      }
      if (started) chunks.push(t[c]);
    }
    if (started) chunks.push('\n');
  }
  return null;
}

function collectAsyncBlockFindings({ filePath, fullText, lines, addedLines }) {
  const findings = [];
  const isStatefulOrRiverpod =
    /\b(Notifier|AsyncNotifier|StreamNotifier|AutoDispose|State<|ConsumerState<|ConsumerStatefulWidget|WidgetRef|Ref\b|@riverpod)\b/.test(
      fullText,
    );
  const navRe =
    /\b(?:context\.push(?:Named|Replacement)?|context\.go(?:Named)?|GoRouter\.of\([^)]*\)\.(?:push|go)|Navigator\.(?:of\([^)]*\)\.)?push\w*)\s*\(/;
  const navGuardRe =
    /\b_?(?:isLoading|isSubmitting|isNavigating|isBusy|isPending|inFlight|isLocked|throttle|debounce|canNavigate|loading|navigating|submitting)\b/i;
  const postAwaitApiRe =
    /\bref\.(?:read|invalidate|refresh|listen|watch)\s*\(|\bstate\s*=|\b(?:Navigator\.of|Navigator\.push|Navigator\.pop|showDialog|showModalBottomSheet|ScaffoldMessenger\.of)\s*\(/;

  const reportedRiv = new Set();

  // Collect same-file bool helper methods/getters whose body checks mounted / ref.mounted / context.mounted
  const mountedHelperNames = new Set();
  for (let i = 0; i < lines.length; i += 1) {
    const cleanLine = stripStringsAndComments(lines[i]);
    const helperMatch = /\bbool\s+(?:get\s+)?([A-Za-z_]\w*)\s*(?:\([^)]*\))?\s*(=>|\{)/.exec(cleanLine);
    if (!helperMatch) continue;
    const helperName = helperMatch[1];
    let bodyText = '';
    if (helperMatch[2] === '=>') {
      for (let j = i; j < Math.min(lines.length, i + 6); j += 1) {
        const seg = stripStringsAndComments(lines[j]);
        bodyText += `${seg}\n`;
        if (seg.includes(';')) break;
      }
    } else {
      const openCol = cleanLine.indexOf('{', helperMatch.index);
      const endIdx = openCol >= 0 ? findBlockEnd(lines, i, openCol) : i;
      bodyText = lines.slice(i, endIdx + 1).map(stripStringsAndComments).join('\n');
    }
    if (/\b(?:ref\.mounted|context\.mounted|!\s*mounted|\bmounted\b)\b/.test(bodyText)) {
      mountedHelperNames.add(helperName);
    }
  }
  const mountedHelperRe =
    mountedHelperNames.size > 0
      ? new RegExp(`\\b(?:${[...mountedHelperNames].map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})\\b`)
      : null;

  walkMatchedBlocks(lines, addedLines, /\basync\s*\{/, ({ startIdx, endIdx }) => {
    const blockText = lines.slice(Math.max(0, startIdx - 1), endIdx + 1).map(stripStringsAndComments).join('\n');
    const hasNavGuard = navGuardRe.test(blockText);
    let seenAwait = false;
    let mountedGuarded = false;
    let nestedDepth = 0;
    let inArrow = false;

    for (let k = startIdx; k <= endIdx; k += 1) {
      const clean = stripStringsAndComments(lines[k]);
      const lineNo = k + 1;

      if (k === startIdx) {
        if (/\bawait\b/.test(clean)) {
          seenAwait = true;
          if (!hasNavGuard && navRe.test(clean) && addedLines.has(lineNo) && !hasInlineSuppression(lines, k, 'FLR-ASYNC-04')) {
            findings.push({
              severity: 'P1',
              ruleId: 'FLR-ASYNC-04',
              file: filePath,
              line: lineNo,
              message: 'async 方法 await 后直接路由 push/go 跳转，缺少防连点状态约束（弱网连续点击会重复入栈）。',
              suggestion: '优先将按钮禁用态绑定到控制器异步状态（如 AsyncValue.isLoading），或在交互源头统一防重。',
            });
          }
        }
        continue;
      }

      if (nestedDepth > 0) {
        for (const ch of clean) {
          if (ch === '{') nestedDepth += 1;
          else if (ch === '}') nestedDepth -= 1;
        }
        if (nestedDepth < 0) nestedDepth = 0;
        continue;
      }
      if (inArrow) {
        if (clean.includes(';')) inArrow = false;
        continue;
      }
      if (/\)\s*(?:async\s*)?=>/.test(clean)) {
        if (!clean.includes(';')) inArrow = true;
        continue;
      }
      const nestedFn = /(?:\)|=>)\s*\{/.exec(clean);
      const isCtrl = /\b(?:if|for|while|switch|catch|else|try|finally)\b/.test(
        clean.slice(0, nestedFn ? nestedFn.index + 1 : clean.length),
      );
      if (nestedFn && !isCtrl) {
        let delta = 0;
        for (let c = nestedFn.index; c < clean.length; c += 1) {
          if (clean[c] === '{') delta += 1;
          else if (clean[c] === '}') delta -= 1;
        }
        if (delta > 0) {
          nestedDepth = delta;
          continue;
        }
        if (delta === 0) continue;
      }

      if (
        /\b(?:ref\.mounted|context\.mounted|!\s*mounted|\bmounted\b)\b/.test(clean) ||
        (mountedHelperRe && mountedHelperRe.test(clean))
      ) {
        mountedGuarded = true;
      }

      if (seenAwait && addedLines.has(lineNo)) {
        if (
          isStatefulOrRiverpod &&
          !mountedGuarded &&
          postAwaitApiRe.test(clean) &&
          !reportedRiv.has(lineNo) &&
          !hasInlineSuppression(lines, k, 'FLR-ASYNC-03')
        ) {
          reportedRiv.add(lineNo);
          findings.push({
            severity: 'P1',
            ruleId: 'FLR-ASYNC-03',
            file: filePath,
            line: lineNo,
            message: 'async 方法在 await 后直接访问 ref / state / Navigator / Dialog，存在销毁后继续执行风险。',
            suggestion: '先排查为何任务在页面/Provider 销毁后仍未取消（如缺 onDispose/CancelToken 或应上提生命周期），勿无脑堆砌 if (!mounted) return。',
          });
        }
        if (!hasNavGuard && navRe.test(clean) && !hasInlineSuppression(lines, k, 'FLR-ASYNC-04')) {
          findings.push({
            severity: 'P1',
            ruleId: 'FLR-ASYNC-04',
            file: filePath,
            line: lineNo,
            message: 'async 方法 await 后直接路由 push/go 跳转，缺少防连点状态约束（弱网连续点击会重复入栈）。',
            suggestion: '优先将按钮禁用态绑定到控制器异步状态（如 AsyncValue.isLoading），或在交互源头统一防重。',
          });
        }
      }

      if (/\bawait\b/.test(clean)) {
        seenAwait = true;
        mountedGuarded = false;
      }
    }
  });

  return findings;
}

function collectBuildAndLifecycleFindings({ filePath, lines, addedLines }) {
  const findings = [];
  const reportedWatch = new Set();

  const controllerAllocRe = /\b(?:TextEditingController|ScrollController|AnimationController|TabController|PageController|FocusNode)\s*\(/;
  const directApiInBuildRe =
    /\b(?:ref\.read\([^)]+\)\.(?:fetch|load|get|post|query|request|refresh)\w*\s*\(|ref\.(?:invalidate|refresh)\s*\()/;
  const callbackStartRe =
    /\b(?:onPressed|onTap|onLongPress|onChanged|onSubmitted|onRefresh|builder|addPostFrameCallback|_runAfterBuild)\s*[:(]|(?:\bref\.|\.\.)listen(?:Manual)?\s*\(/;

  walkMatchedBlocks(lines, addedLines, /\bWidget\s+build\s*\([^)]*\)\s*\{/, ({ startIdx, endIdx }) => {
    for (let k = startIdx + 1; k <= endIdx; k += 1) {
      const lineNo = k + 1;
      if (!addedLines.has(lineNo)) continue;
      const t = stripStringsAndComments(lines[k]);

      if (controllerAllocRe.test(t) && !hasInlineSuppression(lines, k, 'FLR-PATCH-01')) {
        findings.push({
          severity: 'P1',
          ruleId: 'FLR-PATCH-01',
          file: filePath,
          line: lineNo,
          message: '在 Widget.build() 内直接实例化 Controller / FocusNode（每次重建都泄露旧实例并丢失状态）。',
          suggestion: '移至 State.initState() 并配对 dispose()，或在 HookWidget 中改用 use*Controller Hook。',
        });
      }

      if (directApiInBuildRe.test(t) && !hasInlineSuppression(lines, k, 'FLR-ASYNC-01')) {
        const nearAbove = lines.slice(Math.max(startIdx + 1, k - 12), k + 1).map(stripStringsAndComments).join('\n');
        if (!callbackStartRe.test(nearAbove)) {
          findings.push({
            severity: 'P0',
            ruleId: 'FLR-ASYNC-01',
            file: filePath,
            line: lineNo,
            message: '在 Widget.build() 顶层直接触发接口请求或 ref.invalidate/refresh，极易导致重复请求或无限循环。',
            suggestion: '将初始化请求移至 Notifier.build() / initState() 或用户交互回调中，严禁在渲染路径触发副作用。',
          });
        }
      }
    }
  });

  // FLR-ASYNC-02: ref.watch in lifecycle or event callbacks
  walkMatchedBlocks(lines, addedLines, /\b(?:void\s+)?(initState|dispose|didUpdateWidget)\s*\([^)]*\)\s*(?:async\s*)?\{/, ({ startIdx, endIdx, match }) => {
    for (let k = startIdx + 1; k <= endIdx; k += 1) {
      const ln = k + 1;
      if (!addedLines.has(ln) || reportedWatch.has(ln)) continue;
      if (/\bref\.watch\s*\(/.test(stripStringsAndComments(lines[k])) && !hasInlineSuppression(lines, k, 'FLR-ASYNC-02')) {
        reportedWatch.add(ln);
        findings.push({
          severity: 'P0',
          ruleId: 'FLR-ASYNC-02',
          file: filePath,
          line: ln,
          message: `在 ${match[1]}() 生命周期方法中误用 ref.watch()。`,
          suggestion: '生命周期与事件回调中必须使用 ref.read()，严禁使用 ref.watch()。',
        });
      }
    }
  });

  const cbRe = /\b(onPressed|onTap|onLongPress|onChanged|onSubmitted)\s*:\s*(?:\([^)]*\)\s*(?:async\s*)?\{|\([^)]*\)\s*(?:async\s*)?=>)/;
  for (let i = 0; i < lines.length; i += 1) {
    const clean = stripStringsAndComments(lines[i]);
    const m = cbRe.exec(clean);
    if (!m) continue;
    if (clean.includes('=>')) {
      const ln = i + 1;
      if (addedLines.has(ln) && !reportedWatch.has(ln) && /\bref\.watch\s*\(/.test(clean) && !hasInlineSuppression(lines, i, 'FLR-ASYNC-02')) {
        reportedWatch.add(ln);
        findings.push({
          severity: 'P0',
          ruleId: 'FLR-ASYNC-02',
          file: filePath,
          line: ln,
          message: `在 ${m[1]} 回调中误用 ref.watch()。`,
          suggestion: '事件回调中必须使用 ref.read()，严禁使用 ref.watch()。',
        });
      }
      continue;
    }
    const openCol = clean.indexOf('{', m.index);
    if (openCol < 0) continue;
    const endIdx = findBlockEnd(lines, i, openCol);
    for (let k = i; k <= endIdx; k += 1) {
      const ln = k + 1;
      if (!addedLines.has(ln) || reportedWatch.has(ln)) continue;
      if (/\bref\.watch\s*\(/.test(stripStringsAndComments(lines[k])) && !hasInlineSuppression(lines, k, 'FLR-ASYNC-02')) {
        reportedWatch.add(ln);
        findings.push({
          severity: 'P0',
          ruleId: 'FLR-ASYNC-02',
          file: filePath,
          line: ln,
          message: `在 ${m[1]} 回调中误用 ref.watch()。`,
          suggestion: '事件回调中必须使用 ref.read()，严禁使用 ref.watch()。',
        });
      }
    }
  }

  // FLR-ASYNC-05: >= 5 remote/repository API requests fired inside a single initialization method
  const apiCallRe =
    /\b(?!(?:prefs|preferences|sharedPreferences|box|cache|map|json|headers|params|queryParams|state|data|config|env|getIt|locator|Get)\b)\w+\.(?:fetch|post|put|delete|load|query|request)\w*\s*\(|\b\w*(?:api|repo|repository|service|client|datasource|dataSource|remote)\w*\.get\w*\s*\(/gi;
  walkMatchedBlocks(lines, addedLines, /\b(?:Future<[^>]+>|FutureOr<[^>]+>|void)\s+\w+\s*\([^)]*\)\s*(?:async\s*)?\{/, ({ startIdx, endIdx, match }) => {
    if (hasInlineSuppression(lines, startIdx, 'FLR-ASYNC-05')) return;
    const headerSlice = stripStringsAndComments(lines[startIdx]).slice(match.index + match[0].length);
    const body = [headerSlice, ...lines.slice(startIdx + 1, endIdx + 1).map(stripStringsAndComments)].join('\n');
    const matches = body.match(apiCallRe) || [];
    if (matches.length >= 5) {
      findings.push({
        severity: 'P1',
        ruleId: 'FLR-ASYNC-05',
        file: filePath,
        line: startIdx + 1,
        message: `单个方法内并发/连续发起 ${matches.length} 个接口请求（易造成首页/进房请求风暴与弱网拥塞）。`,
        suggestion: '评估合并后端聚合接口，或按首屏渲染优先级分批/按需延迟加载。',
      });
    }
  });

  return findings;
}

function extractParenCallText(lines, startIdx, openCol) {
  let depth = 0;
  let started = false;
  let quote = '';
  let escaped = false;
  const chunks = [];
  for (let i = startIdx; i < Math.min(lines.length, startIdx + 10); i += 1) {
    const t = stripLineComment(lines[i]);
    for (let c = i === startIdx ? Math.max(0, openCol) : 0; c < t.length; c += 1) {
      const ch = t[c];
      if (quote) {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === quote) quote = '';
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '(') {
        depth += 1;
        started = true;
      } else if (ch === ')') {
        depth -= 1;
        if (started && depth === 0) {
          chunks.push(ch);
          return chunks.join('');
        }
      }
      if (started) chunks.push(ch);
    }
    if (started) chunks.push(' ');
  }
  return chunks.join('');
}

const SENSITIVE_KEY_RE =
  /['"](?:(?:[a-z0-9_.\-/]*[_.\-/])?(?:access_?token|refresh_?token|auth_?token|id_?token|session_?token|bearer_?token|api_?token|jwt_?token|password|passwd|secret|private_?key|auth_?code)(?:[_.\-/][a-z0-9_.\-/]*)?|(?:[a-z0-9_.\-/]*[_.\-/])?token)['"]/i;

function collectLineRules({ filePath, fullText, lines, addedLines, isDemoFile }) {
  const findings = [];
  const isLibFile = isLibPath(filePath);
  const isPresentationOrDomain = isLibFile && (filePath.includes('/presentation/') || filePath.includes('/domain/'));
  const cleanFull = fullText.split(/\r?\n/).map(stripStringsAndComments).join('\n');

  const leakChecks = [
    { re: /\bTimer(?:\.periodic)?\s*\(/, fieldRe: /\b(_?\w+)\s*=\s*Timer(?:\.periodic)?\s*\(/g, rel: /\.cancel\s*\(|ref\.onDispose\s*\(/g, msg: 'Timer 未见配对 cancel() / ref.onDispose()' },
    { re: /\bStreamSubscription\b|\.\s*listen\s*\(/, fieldRe: /\b(_?\w+)\s*=\s*[^;\n]*\.\s*listen\s*\(/g, rel: /\.cancel\s*\(|ref\.onDispose\s*\(/g, msg: 'StreamSubscription / .listen() 未见配对 cancel() / ref.onDispose()' },
    { re: /\bWidgetsBinding\.instance\.addObserver\s*\(/, fieldRe: null, rel: /\bremoveObserver\s*\(/g, msg: 'WidgetsBindingObserver 未见配对 removeObserver()' },
    { re: /\b(?:TextEditingController|ScrollController|AnimationController|TabController|PageController|FocusNode)\s*\(/, fieldRe: /\b(_?\w+)\s*=\s*(?:TextEditingController|ScrollController|AnimationController|TabController|PageController|FocusNode)\s*\(/g, rel: /\.dispose\s*\(|ref\.onDispose\s*\(/g, msg: 'Controller / FocusNode 未见配对 dispose()' },
  ];

  for (const [lineNo, text] of addedLines.entries()) {
    const idx = lineNo - 1;
    const trimmed = text.trim();
    if (!trimmed) continue;

    // Bare lint ignore without rationale -> FLR-PATCH-03
    const ignoreMatch = /\/\/\s*ignore(?:_for_file)?:\s*(.+)$/.exec(trimmed);
    if (ignoreMatch) {
      const prev = idx > 0 ? lines[idx - 1].trim() : '';
      const hasReason = /(--|—|\s+原因[:：]|\s+because\b)/i.test(ignoreMatch[1]) || (prev.startsWith('//') && !prev.startsWith('// ignore'));
      if (!hasReason && !hasInlineSuppression(lines, idx, 'FLR-PATCH-03')) {
        findings.push({
          severity: 'P1',
          ruleId: 'FLR-PATCH-03',
          file: filePath,
          line: lineNo,
          message: '新增 Lint 抑制注释（ignore / ignore_for_file）未说明理由。',
          suggestion: '优先修复 Lint；确需忽略请在上一行或注释末尾补充明确原因（如 `-- reason`）。',
        });
      }
      continue;
    }

    if (trimmed.startsWith('//') || trimmed.startsWith('///') || trimmed.startsWith('*')) continue;

    const codeOnly = stripLineComment(text);
    const codeNoStrings = stripStringsAndComments(text);

    // FLR-SEC-01 [P0]: Sensitive credentials in SharedPreferences (supports single-line & multiline calls)
    const setStrMatch = isLibFile ? /\.(setString|setStringList)\s*\(/.exec(codeOnly) : null;
    if (setStrMatch && !/secure/i.test(codeOnly) && !hasInlineSuppression(lines, idx, 'FLR-SEC-01')) {
      const openCol = codeOnly.indexOf('(', setStrMatch.index);
      const callArgs = extractParenCallText(lines, idx, openCol);
      if (SENSITIVE_KEY_RE.test(callArgs)) {
        findings.push({
          severity: 'P0',
          ruleId: 'FLR-SEC-01',
          file: filePath,
          line: lineNo,
          message: '将敏感凭证（Token/密码/密钥）写入明文键值存储（SharedPreferences）。',
          suggestion: '敏感凭证必须使用 FlutterSecureStorage 持久化。',
        });
      }
    }

    // FLR-SEC-02 [P0]: Hardcoded sandbox=true without debug guard
    if (isLibFile && /\b\w*sandbox\w*\s*[:=]\s*true\b/i.test(codeNoStrings) && !hasInlineSuppression(lines, idx, 'FLR-SEC-02')) {
      const win = lines.slice(Math.max(0, idx - 6), Math.min(lines.length, idx + 2)).join('\n');
      if (!/\b(kDebugMode|assert\s*\(|developerMode|devMode)\b/i.test(win)) {
        findings.push({
          severity: 'P0',
          ruleId: 'FLR-SEC-02',
          file: filePath,
          line: lineNo,
          message: '沙箱（sandbox）标志硬编码为 true 且附近缺少 Debug/开发者模式守卫。',
          suggestion: '沙箱开关必须受 kDebugMode 与显式开发者开关共同保护，防止泄漏到正式包。',
        });
      }
    }

    // FLR-SEC-03 [P0]: Production Mock / Fake leftover
    if (
      isLibFile &&
      !isDemoFile &&
      !hasInlineSuppression(lines, idx, 'FLR-SEC-03') &&
      (/\b(?:useMock|enableMock|kEnableMock|isMockEnabled)\s*[:=]\s*true\b/i.test(codeNoStrings) ||
        /\b(?:Mock|Fake)[A-Z][A-Za-z0-9_]*(?:Repository|DataSource|Service|Api|Client)\s*\(/.test(codeNoStrings))
    ) {
      findings.push({
        severity: 'P0',
        ruleId: 'FLR-SEC-03',
        file: filePath,
        line: lineNo,
        message: '生产代码路径新增默认开启的 Mock 开关或 Mock/Fake 实现。',
        suggestion: '请移除生产路径的 Mock 残留，仅保留在 test/ 或 demo/ 中。',
      });
    }

    // FLR-ARCH-02 [P1]: Raw Map in Presentation / Domain
    if (
      isPresentationOrDomain &&
      /\bMap\s*<\s*String\s*,\s*(?:dynamic|Object\?)\s*>/.test(codeNoStrings) &&
      !/\b(?:fromJson|toJson)\b/.test(codeNoStrings) &&
      !hasInlineSuppression(lines, idx, 'FLR-ARCH-02')
    ) {
      findings.push({
        severity: 'P1',
        ruleId: 'FLR-ARCH-02',
        file: filePath,
        line: lineNo,
        message: 'Presentation / Domain 层新增 raw Map（Map<String, dynamic|Object?>）契约。',
        suggestion: '接口与缓存响应应在 Data 边界转为强类型 DTO / Domain Entity，禁止 raw Map 透传。',
      });
    }

    // FLR-ARCH-03 [P1]: Unsafe raw JSON numeric cast `['x'] as int/double` (supports 2-line wrap)
    const twoLineCode = `${codeOnly} ${stripLineComment(lines[idx + 1] ?? '').trim()}`;
    if (
      isLibFile &&
      !isDemoFile &&
      (/\[['"][^'"]+['"]\]\s+as\s+(?:int|double)\b/.test(codeOnly) ||
        (/\[['"][^'"]+['"]\]\s*$/.test(codeOnly.trim()) && /\[['"][^'"]+['"]\]\s+as\s+(?:int|double)\b/.test(twoLineCode))) &&
      !hasInlineSuppression(lines, idx, 'FLR-ARCH-03')
    ) {
      findings.push({
        severity: 'P1',
        ruleId: 'FLR-ARCH-03',
        file: filePath,
        line: lineNo,
        message: '对 Map/JSON 字段直接使用 `as int` / `as double` 强转（类型抖动或 null 时线上必抛 TypeError）。',
        suggestion: '请使用容错数值解析方法（如 num.tryParse / 类型安全转换器）。',
      });
    }

    // FLR-PATCH-01 [P1]: Missing resource disposal in file (also flags distinct fields > release calls)
    if (
      isLibFile &&
      !isDemoFile &&
      !/\buse(?:TextEditing|Scroll|Animation|Tab|Page)?Controller\b/.test(codeNoStrings) &&
      !/(?:\bref\.|\.\.)listen(?:Manual)?\s*\(/.test(codeNoStrings) &&
      !hasInlineSuppression(lines, idx, 'FLR-PATCH-01')
    ) {
      for (const c of leakChecks) {
        if (!c.re.test(codeNoStrings)) continue;
        const releaseMatches = cleanFull.match(c.rel) || [];
        const hasOnDispose = /\bref\.onDispose\s*\(/.test(cleanFull);
        let missingRelease = releaseMatches.length === 0;
        if (!missingRelease && !hasOnDispose && c.fieldRe) {
          const distinctFields = new Set();
          for (const m of cleanFull.matchAll(c.fieldRe)) distinctFields.add(m[1]);
          if (distinctFields.size > releaseMatches.length) {
            missingRelease = true;
          }
        }
        if (missingRelease) {
          findings.push({
            severity: 'P1',
            ruleId: 'FLR-PATCH-01',
            file: filePath,
            line: lineNo,
            message: `潜在内存泄漏：${c.msg}。`,
            suggestion: '请在 State.dispose() 或 ref.onDispose() 中成对释放所有订阅、定时器、Observer 或 Controller。',
          });
          break;
        }
      }
    }

    // FLR-PATCH-02 [P1]: Empty catch or token-logging catch
    const catchMatch = isLibFile ? /\bcatch\s*\([^)]*\)\s*\{/.exec(codeNoStrings) : null;
    if (catchMatch && !hasInlineSuppression(lines, idx, 'FLR-PATCH-02')) {
      const body = extractBraceBody(lines, idx, catchMatch.index + catchMatch[0].length - 1);
      if (body !== null) {
        const cleaned = body.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '').trim();
        if (cleaned.length === 0) {
          findings.push({
            severity: 'P1',
            ruleId: 'FLR-PATCH-02',
            file: filePath,
            line: lineNo,
            message: '检测到静默吞异常的空 catch 块。',
            suggestion: '禁止只补一句 Log.d 糊弄通过；请排查为何捕获异常并按契约映射 Failure/错误态或向上抛出。',
          });
        } else if (
          !/\b(?:rethrow|throw\b|state\s*=|return\b|Log\.e\b|Log\.w\b|onError|completer\.completeError)/i.test(cleaned) &&
          /^(?:Log\.d|Log\.i|debugPrint|print)\s*\([^;]*\);?$/.test(cleaned)
        ) {
          findings.push({
            severity: 'P1',
            ruleId: 'FLR-PATCH-02',
            file: filePath,
            line: lineNo,
            message: 'catch 块仅有一句调试打印（疑似敷衍过检查，依然吞掉了错误流转）。',
            suggestion: '禁止用 debugPrint/Log.d 假装处理异常；请真正暴露错误状态、记录错误级别日志并映射恢复路径。',
          });
        }
      }
    }

    // FLR-ASYNC-06 [P1]: async callback passed to Iterable.forEach (returned Future is silently discarded)
    if (
      isLibFile &&
      !isDemoFile &&
      /\.forEach\s*\(\s*(?:\([^)]*\)|[A-Za-z_]\w*)\s+async\b/.test(codeNoStrings) &&
      !hasInlineSuppression(lines, idx, 'FLR-ASYNC-06')
    ) {
      findings.push({
        severity: 'P1',
        ruleId: 'FLR-ASYNC-06',
        file: filePath,
        line: lineNo,
        message: '在 Iterable.forEach 中使用 async 回调（forEach 会忽略返回的 Future，外层不会等待且异常易脱轨）。',
        suggestion: '顺序执行请改为 `for (final item in list) { await ...; }`，并发执行请改为 `await Future.wait(...)`。',
      });
    }

    // FLR-PATCH-03 [P1]: Symptom-patching smells (Future.delayed side-effect, print())
    if (isLibFile && !isDemoFile && !hasInlineSuppression(lines, idx, 'FLR-PATCH-03')) {
      if (/\bFuture\.delayed\s*\(/.test(codeNoStrings)) {
        const win = lines.slice(idx, Math.min(lines.length, idx + 4)).map(stripStringsAndComments).join('\n');
        if (/\b(?:setState\s*\(|ref\.(?:read|invalidate|refresh)\s*\(|state\s*=|context\.(?:push|go)|Navigator\.)/.test(win)) {
          findings.push({
            severity: 'P1',
            ruleId: 'FLR-PATCH-03',
            file: filePath,
            line: lineNo,
            message: '使用 Future.delayed() 延时后再改状态/跳路由（典型补丁写法，弱网或慢设备必复现时序 Bug）。',
            suggestion: '请找出真正的前置就绪事件（Future/Stream 完成、mounted 或状态机转换），勿用硬编码延时掩盖竞态。',
          });
        }
      } else if (/(?:^|[^\w.])print\s*\(/.test(codeNoStrings)) {
        findings.push({
          severity: 'P1',
          ruleId: 'FLR-PATCH-03',
          file: filePath,
          line: lineNo,
          message: '生产代码中新增原生 print() 调用。',
          suggestion: '改用项目统一日志工具（如 Log.d / Log.e），并注意敏感信息脱敏。',
        });
      }
    }
  }

  return findings;
}

export function collapseRepeatedFindings(findings, maxPerRulePerFile = 3) {
  const buckets = new Map();
  const out = [];
  for (const f of findings) {
    const key = `${f.file}|${f.ruleId}`;
    const list = buckets.get(key) || [];
    list.push(f);
    buckets.set(key, list);
  }
  for (const list of buckets.values()) {
    if (list.length <= maxPerRulePerFile) {
      out.push(...list);
    } else {
      const head = list.slice(0, maxPerRulePerFile);
      const rest = list.length - maxPerRulePerFile;
      head[head.length - 1] = {
        ...head[head.length - 1],
        message: `${head[head.length - 1].message}（同文件另有 ${rest} 处同类问题，请一并排查）`,
      };
      out.push(...head);
    }
  }
  return out;
}

function collectPlatformFileFindings({ filePath, fullText, addedLines, hasWebTarget }) {
  const findings = [];
  const lines = fullText.split(/\r?\n/);

  // 1. AndroidManifest.xml checks
  if (/(^|\/)AndroidManifest\.xml$/i.test(filePath)) {
    const isDebugOrProfileManifest = /(?:^|\/)src\/(?:debug|profile)\//i.test(filePath);
    for (const [lineNo, raw] of addedLines.entries()) {
      const t = raw.trim();
      if (!t || t.startsWith('<!--')) continue;
      if (!isDebugOrProfileManifest && /android:usesCleartextTraffic\s*=\s*["']true["']/i.test(t)) {
        findings.push({
          severity: 'P0',
          ruleId: 'FLR-PLAT-01',
          file: filePath,
          line: lineNo,
          message: 'AndroidManifest.xml 新增 android:usesCleartextTraffic="true"（允许全量明文 HTTP 流量，存在中间人劫持风险）。',
          suggestion: '使用 HTTPS 或仅在 src/debug/AndroidManifest.xml / networkSecurityConfig 中局部开启，勿在正式清单开启全局明文。',
        });
      }
      if (/android:allowBackup\s*=\s*["']true["']/i.test(t)) {
        findings.push({
          severity: 'P1',
          ruleId: 'FLR-PLAT-01',
          file: filePath,
          line: lineNo,
          message: 'AndroidManifest.xml 开启了 android:allowBackup="true"（可能通过 ADB 备份导出应用敏感数据）。',
          suggestion: '建议设为 false 或通过 dataExtractionRules/fullBackupContent 排除敏感目录。',
        });
      }
      if (/<(activity|service|receiver)\b/i.test(t)) {
        const block = lines.slice(Math.max(0, lineNo - 1), Math.min(lines.length, lineNo + 12)).join('\n');
        if (/<intent-filter\b/i.test(block) && !/android:exported\s*=/i.test(block)) {
          findings.push({
            severity: 'P0',
            ruleId: 'FLR-PLAT-01',
            file: filePath,
            line: lineNo,
            message: '含 <intent-filter> 的 Android 组件缺少 android:exported 属性（Android 12+ 编译/安装必失败）。',
            suggestion: '显式声明 android:exported="true" 或 "false"。',
          });
        }
      }
    }
    return findings;
  }

  // 2. iOS Info.plist checks
  if (/(^|\/)Info\.plist$/i.test(filePath)) {
    for (const [lineNo, raw] of addedLines.entries()) {
      if (/<key>\s*NSAllowsArbitraryLoads\s*<\/key>/i.test(raw) || /\bNSAllowsArbitraryLoads\b/i.test(raw)) {
        let nextTag = '';
        for (let j = lineNo; j < Math.min(lines.length, lineNo + 8); j += 1) {
          const candidate = lines[j].replace(/<!--[\s\S]*?-->/g, '').trim();
          if (!candidate) continue;
          nextTag = candidate;
          break;
        }
        if (/^<true\s*\/>/i.test(nextTag)) {
          findings.push({
            severity: 'P0',
            ruleId: 'FLR-PLAT-01',
            file: filePath,
            line: lineNo,
            message: 'iOS Info.plist 开启了 NSAllowsArbitraryLoads=true（全局关闭 ATS 传输安全，App Store 审核易被拒）。',
            suggestion: '改用 HTTPS 或仅针对特定老旧域名配置 NSExceptionDomains。',
          });
        }
      }
    }
    return findings;
  }

  // 3. Dart cross-platform checks (Web safety + PlatformChannel boundary)
  if (!filePath.endsWith('.dart') || isTestPath(filePath)) {
    return findings;
  }
  const isLibFile = isLibPath(filePath);
  if (!isLibFile) return findings;

  const isPresentation = filePath.includes('/presentation/');
  const cleanFull = lines.map(stripStringsAndComments).join('\n');
  const hasKIsWebGuard = /\bkIsWeb\b/.test(cleanFull);

  for (const [lineNo, raw] of addedLines.entries()) {
    const idx = lineNo - 1;
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('///')) continue;
    const codeOnly = stripLineComment(raw);
    const codeNoStrings = stripStringsAndComments(raw);

    // Unconditional dart:io import when repo supports web
    if (
      hasWebTarget &&
      /^\s*(?:import|export)\s+['"]dart:io['"]/.test(codeOnly) &&
      !/\bif\s*\(\s*dart\.library\./.test(codeOnly) &&
      !hasInlineSuppression(lines, idx, 'FLR-PLAT-01')
    ) {
      findings.push({
        severity: 'P1',
        ruleId: 'FLR-PLAT-01',
        file: filePath,
        line: lineNo,
        message: '项目包含 web/ 目标但直接导入了 `dart:io`（Web 端编译/运行会直接报错）。',
        suggestion: '跨平台共享代码请使用条件导入（if (dart.library.io)）或改用 defaultTargetPlatform / 平台抽象层。',
      });
    }

    // Platform.isAndroid / Platform.isIOS without kIsWeb guard
    if (
      hasWebTarget &&
      /\bPlatform\.(?:isAndroid|isIOS|isMacOS|isWindows|isLinux|operatingSystem)\b/.test(codeNoStrings) &&
      !hasKIsWebGuard &&
      !hasInlineSuppression(lines, idx, 'FLR-PLAT-01')
    ) {
      findings.push({
        severity: 'P1',
        ruleId: 'FLR-PLAT-01',
        file: filePath,
        line: lineNo,
        message: '直接访问 `Platform.is*` 但文件内未见 `kIsWeb` 守卫（Web 端运行必抛 UnsupportedError）。',
        suggestion: '先判断 `!kIsWeb && Platform.is...`，或在 UI 层改用 `defaultTargetPlatform`。',
      });
    }

    // Presentation directly invoking MethodChannel / EventChannel / BasicMessageChannel
    if (
      isPresentation &&
      /\b(?:MethodChannel|EventChannel|BasicMessageChannel)\s*\(/.test(codeNoStrings) &&
      !hasInlineSuppression(lines, idx, 'FLR-PLAT-02')
    ) {
      findings.push({
        severity: 'P0',
        ruleId: 'FLR-PLAT-02',
        file: filePath,
        line: lineNo,
        message: 'Presentation UI 层直接构造/调用原生 PlatformChannel（绕过防腐层，极难测试且易泄漏原生差异）。',
        suggestion: '将 MethodChannel/EventChannel 封装进 Core/Data Service，通过 Domain 接口向 UI 暴露。',
      });
    }
  }

  return findings;
}

/**
 * Pure deterministic analyzer for a single file's added lines + full text.
 */
export function analyzeFileChanges({ filePath, fullText, addedLines, hasWebTarget = false }) {
  const findings = [];
  const normalized = filePath.replaceAll('\\', '/');
  const lines = fullText.split(/\r?\n/);

  // FLR-SEC-04 [P0]: Temporary / backup / real env files or allowlist expansion
  if (/\.(bak|orig|tmp)$/i.test(normalized) || /^reviews\//i.test(normalized) || /(^|\/)\.env\.(dev|pre|prod|local|staging)$/i.test(normalized)) {
    return [{
      severity: 'P0',
      ruleId: 'FLR-SEC-04',
      file: normalized,
      line: 1,
      message: '检测到临时备份、评审草稿或真实环境配置文件，严禁提交。',
      suggestion: '移出本次提交，环境配置模板仅维护 .env.example。',
    }];
  }

  if (ALLOWLIST_PATTERN.test(normalized)) {
    const addedEntries = [];
    for (const [lineNo, text] of addedLines.entries()) {
      const trimmed = text.trim();
      if (trimmed && !trimmed.startsWith('#') && !trimmed.startsWith('//')) addedEntries.push(lineNo);
    }
    if (addedEntries.length > 0) {
      findings.push({
        severity: 'P0',
        ruleId: 'FLR-SEC-04',
        file: normalized,
        line: addedEntries[0],
        message: addedEntries.length > 1
          ? `向质量白名单/基线文件新增 ${addedEntries.length} 行豁免条目。`
          : '向质量白名单/基线文件新增豁免条目。',
        suggestion: '优先修复根因而非扩白名单；确属合规例外须附规格依据、退出条件并经审批。',
      });
    }
    return findings;
  }

  if (isGeneratedPath(normalized)) return findings;

  findings.push(...collectPlatformFileFindings({ filePath: normalized, fullText, addedLines, hasWebTarget }));

  if (!normalized.endsWith('.dart')) return findings;
  if (isTestPath(normalized)) return collapseRepeatedFindings(findings);

  const isDemoFile = normalized.includes('/uikit/demo/') || normalized.endsWith('_demo.dart') || normalized.endsWith('_mock_data.dart');

  findings.push(...collectLineRules({ filePath: normalized, fullText, lines, addedLines, isDemoFile }));

  if (isLibPath(normalized) && !isDemoFile) {
    findings.push(...collectAsyncBlockFindings({ filePath: normalized, fullText, lines, addedLines }));
    findings.push(...collectBuildAndLifecycleFindings({ filePath: normalized, lines, addedLines }));

    // FLR-NAV-02 [P1]: Direct Navigator.pop() in a PopScope(canPop: ...) file bypasses PopScope guard
    if (/\bPopScope\s*\([\s\S]{0,180}\bcanPop\s*:/.test(fullText)) {
      const popScopeAdded = [...addedLines.values()].some((l) => /\bPopScope\b/.test(stripStringsAndComments(l)));
      const scanPopLines = popScopeAdded
        ? lines.map((l, idx) => [idx + 1, l])
        : [...addedLines.entries()];
      for (const [ln, raw] of scanPopLines) {
        const t = stripStringsAndComments(raw);
        if (/\bNavigator\s*\.\s*pop\s*\(\s*context\s*\)/.test(t) || /\bNavigator\s*\.\s*of\s*\(\s*context\s*\)\s*\.\s*pop\s*\(\s*\)/.test(t)) {
          const ctxWindow = lines.slice(Math.max(0, ln - 4), ln).join('\n');
          if (!/\bisCurrent\b/.test(ctxWindow)) {
            findings.push({
              severity: 'P1',
              ruleId: 'FLR-NAV-02',
              file: normalized,
              line: ln,
              message: '同文件存在 PopScope(canPop: ...)，但此处直接调用 Navigator.pop()，会绕过返回拦截（如提交/支付在途仍可从顶栏退出）。',
              suggestion: '改为 Navigator.maybePop(context) 以统一经过 PopScope 拦截。',
            });
          }
        }
      }
    }

    // FLR-INPUT-01 [P1]: TextInputFormatter / FilteringTextInputFormatter.deny blindly stripping separators/whitespace/newlines
    const hasStrictThousandsRegex = /,\s*\\d\{3\}/.test(fullText);
    for (const [ln, raw] of addedLines.entries()) {
      if (hasInlineSuppression(lines, ln - 1, 'FLR-INPUT-01')) continue;
      const clean = raw.replace(/\/\/.*$/, '');
      const blindDeny = /\bFilteringTextInputFormatter\s*\.\s*deny\s*\(\s*(?:RegExp\s*\([^)]*(?:\\s|,|，|\\n|\\r)[^)]*\)|['"][,，\s\r\n]+['"])\s*\)/.test(clean);
      const blindReplace = /\b(?:TextInputFormatter|formatEditUpdate)\b/.test(fullText) &&
        /\.replaceAll\s*\(\s*(?:RegExp\s*\([^)]*(?:\\s|,|，|\\n|\\r)[^)]*\)|['"][,，\s\r\n]+['"])\s*,\s*['"]['"]\s*\)/.test(clean);
      if (blindDeny || blindReplace) {
        // Exempt comma-only stripping inside an explicit thousands-grouping regex guard (e.g. `if (_grouped.hasMatch(text)) { text.replaceAll(',', '') }`).
        const commaOnlyReplace = !blindDeny && /\.replaceAll\s*\(\s*['"][,，]+['"]\s*,\s*['"]['"]\s*\)/.test(clean);
        const nearAbove = lines.slice(Math.max(0, ln - 4), ln - 1).map(stripStringsAndComments).join('\n');
        const guardedByThousandsCheck = commaOnlyReplace && hasStrictThousandsRegex && /\bif\s*\([^)]*\.hasMatch\s*\(/.test(nearAbove);
        if (guardedByThousandsCheck) continue;
        findings.push({
          severity: 'P1',
          ruleId: 'FLR-INPUT-01',
          file: normalized,
          line: ln,
          message: '输入格式化器直接删除逗号/空格/换行符并拼接剩余字符（粘贴 "100,50"、"100 50" 或多行文本会被静默篡改为 "10050"）。',
          suggestion: '在格式化前先校验整段输入合法性（含拒绝多行/非法空白/非标准千分位），非法输入直接返回 oldValue，切勿盲目删除分隔符拼接数字。',
        });
      }
    }

  }

  return collapseRepeatedFindings(findings);
}

function readTargetFileContent({ cwd, mode, headRef, filePath }) {
  if (mode === 'uncommitted' || mode === 'branch') {
    const abs = path.join(cwd, filePath);
    return fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : null;
  }
  return tryGit(['show', mode === 'staged' ? `:0:${filePath}` : `${headRef}:${filePath}`], cwd);
}

function discoverLocalContext(cwd, changedPaths) {
  const localDocs = ['REVIEW.md', 'AGENTS.md', 'CONTRIBUTING.md', 'CLEAN_ARCHITECTURE.md'].filter((d) =>
    fs.existsSync(path.join(cwd, d)),
  );
  const featureNames = new Set(changedPaths.map((p) => /features\/([^/]+)\//.exec(p)?.[1]?.toLowerCase()).filter(Boolean));
  const relatedSpecs = [];
  const specsDir = path.join(cwd, 'openspec', 'specs');
  if (fs.existsSync(specsDir)) {
    for (const spec of fs.readdirSync(specsDir).filter((n) => !n.startsWith('.') && n !== 'README.md')) {
      const relSpec = `openspec/specs/${spec}/spec.md`;
      if ([...featureNames].some((f) => spec.toLowerCase().includes(f)) && fs.existsSync(path.join(cwd, relSpec))) {
        relatedSpecs.push(relSpec);
      }
    }
  }
  const projectDir = getProjectOverrideDir(cwd);
  const extraRulesPath = path.join(projectDir, 'extra_rules.md');
  const projectOverrides = fs.existsSync(extraRulesPath) ? [extraRulesPath] : [];
  return { localDocs, relatedSpecs: relatedSpecs.slice(0, 12), projectOverrides };
}

export function getProjectOverrideDir(repoRoot) {
  const baseDir = process.env.FLR_PROJECTS_DIR || path.join(os.homedir(), '.config', 'flr-projects');
  const resolvedRoot = path.resolve(repoRoot);
  let projectName = path.basename(resolvedRoot);
  const commonDirRaw = tryGit(['rev-parse', '--git-common-dir'], resolvedRoot);
  if (commonDirRaw) {
    const commonDir = path.resolve(resolvedRoot, commonDirRaw);
    if (path.basename(commonDir) === '.git') {
      projectName = path.basename(path.dirname(commonDir));
    }
  }
  return path.join(baseDir, projectName);
}

function formatScriptFailureSummary(error) {
  const combined = [error.stderr, error.stdout]
    .map((s) => String(s || '').trim())
    .filter(Boolean)
    .join('\n');
  if (!combined) return '脚本返回非零退出码（无输出）';
  const lines = combined.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const summaryLine = lines.find((l) => /\bERROR:|failed/i.test(l));
  const locLines = lines
    .filter((l) => l !== summaryLine && (/^[-*]\s+\S+:\d+/.test(l) || /\.(dart|xml|plist|arb|yaml|yml|kt|swift|java|m|mm):\d+/.test(l)))
    .slice(0, 3);
  const parts = [];
  if (summaryLine) parts.push(summaryLine);
  parts.push(...locLines);
  const text = parts.length > 0 ? parts.join(' ; ') : (lines[0] || combined.slice(0, 240));
  return text.length > 600 ? `${text.slice(0, 597)}...` : text;
}

function runOptionalRepoChecks(cwd) {
  const findings = [];
  const runScript = (cmd, args, label, file) => {
    try {
      execFileSync(cmd, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) {
      const summary = formatScriptFailureSummary(error);
      findings.push({
        severity: 'P0',
        ruleId: 'FLR-ARCH-01',
        file,
        line: 1,
        message: `${label}失败：${summary}`,
        suggestion: '请修复上述项目门禁报错后再提交。',
      });
    }
  };

  const extraChecks = path.join(getProjectOverrideDir(cwd), 'extra_checks.sh');
  if (fs.existsSync(extraChecks)) {
    runScript('bash', [extraChecks], '本地项目外挂门禁', extraChecks);
  }
  return findings;
}

const WALK_SKIP_DIRS = new Set(['.git', '.dart_tool', 'build', '.fvm', 'node_modules', 'Pods', 'third_party', '.symlinks', '.worktrees']);

function walkDartFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (WALK_SKIP_DIRS.has(entry.name)) continue;
      walkDartFiles(path.join(dir, entry.name), out);
    } else if (entry.name.endsWith('.dart')) {
      out.push(path.join(dir, entry.name));
    }
  }
  return out;
}

const BASE_BRANCH_NAME_PATTERNS = [
  /^(?:main|master|develop|dev|trunk|staging)$/i,
  /^(?:dev|test|release|staging|hotfix)\/.+$/i,
];

function stripOriginPrefix(ref) {
  return ref.startsWith('origin/') ? ref.slice('origin/'.length) : ref;
}

function isBaseBranchName(ref, originHeadShort = null) {
  const short = stripOriginPrefix(ref);
  if (originHeadShort && short === originHeadShort) return true;
  return BASE_BRANCH_NAME_PATTERNS.some((re) => re.test(short));
}

export function detectBranchBaseRef(repoRoot) {
  const explicit = (process.env.FLR_BASE_BRANCH || tryGit(['config', '--get', 'flr.baseBranch'], repoRoot) || '').trim();
  if (explicit && tryGit(['rev-parse', '--verify', `${explicit}^{commit}`], repoRoot)) {
    return explicit;
  }

  const currentBranch = tryGit(['rev-parse', '--abbrev-ref', 'HEAD'], repoRoot);
  if (!currentBranch || currentBranch === 'HEAD') return null;

  const originHeadRef = tryGit(['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'], repoRoot);
  const originHeadShort = originHeadRef ? stripOriginPrefix(originHeadRef) : null;
  if (isBaseBranchName(currentBranch, originHeadShort)) return null;

  const headCommit = tryGit(['rev-parse', '--verify', 'HEAD'], repoRoot);
  if (!headCommit) return null;

  const currentUpstream = tryGit(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}'], repoRoot);
  const refsRaw = tryGit(['for-each-ref', '--format=%(refname:short)', 'refs/remotes/origin', 'refs/heads'], repoRoot) || '';
  const excluded = new Set([currentBranch, `origin/${currentBranch}`, 'origin/HEAD', 'origin']);
  if (currentUpstream) excluded.add(currentUpstream);

  const candidates = refsRaw
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter((ref) => ref && !excluded.has(ref));

  const scoreRef = (ref, allowZeroAhead) => {
    const mergeBase = tryGit(['merge-base', ref, 'HEAD'], repoRoot);
    if (!mergeBase) return null;
    const ahead = Number(tryGit(['rev-list', '--count', `${mergeBase}..HEAD`], repoRoot));
    if (!Number.isFinite(ahead)) return null;
    if (ahead === 0 && !allowZeroAhead) return null;
    const behind = Number(tryGit(['rev-list', '--count', `${mergeBase}..${ref}`], repoRoot)) || 0;
    const isRemote = ref.startsWith('origin/') ? 0 : 1;
    return { ref, ahead, behind, isRemote };
  };

  const pickBest = (list) => {
    if (list.length === 0) return null;
    list.sort((a, b) => (a.ahead - b.ahead) || (a.isRemote - b.isRemote) || (a.behind - b.behind) || a.ref.localeCompare(b.ref));
    return list[0].ref;
  };

  const baseCandidates = candidates
    .filter((ref) => isBaseBranchName(ref, originHeadShort))
    .map((ref) => scoreRef(ref, true))
    .filter(Boolean);
  const bestBase = pickBest(baseCandidates);
  if (bestBase) return bestBase;

  const fallbackCandidates = candidates
    .map((ref) => scoreRef(ref, false))
    .filter(Boolean);
  return pickBest(fallbackCandidates);
}

export function resolveCommitTarget(cwd, ref) {
  const repoRoot = tryGit(['rev-parse', '--show-toplevel'], cwd) || cwd;
  const full = tryGit(['rev-parse', '--verify', `${ref}^{commit}`], repoRoot);
  if (!full) return null;
  const parentsLine = tryGit(['rev-list', '--parents', '-n', '1', full], repoRoot) || '';
  const parts = parentsLine.trim().split(/\s+/);
  if (parts.length >= 3) {
    return {
      baseRef: parts[1],
      headRef: parts[2],
      isMergeCommit: true,
      mergeCommit: full,
      mergeParents: [parts[1], parts[2]],
    };
  }
  if (parts.length === 2) return { baseRef: parts[1], headRef: full, isMergeCommit: false };
  return { baseRef: full, headRef: full, isMergeCommit: false };
}

function collectUntrackedEntries(repoRoot) {
  const raw = tryGit(['ls-files', '--others', '--exclude-standard', '-z'], repoRoot);
  if (!raw) return [];
  const entries = [];
  for (const relPath of raw.split('\0').filter(Boolean)) {
    const abs = path.join(repoRoot, relPath);
    if (!fs.existsSync(abs)) continue;
    const stat = fs.statSync(abs);
    if (!stat.isFile() || stat.size > 1024 * 1024) continue;
    const text = fs.readFileSync(abs, 'utf8');
    if (text.includes('\0')) continue;
    const addedLines = new Map();
    text.split(/\r?\n/).forEach((l, i) => addedLines.set(i + 1, l));
    entries.push({ filePath: relPath, addedLines, preloadedText: text });
  }
  return entries;
}

export function buildReviewBundles(parsedFiles, maxBundleFiles = 8) {
  const excludedFiles = [];
  const groups = new Map();

  const groupKeyFor = (p) => {
    const n = p.replaceAll('\\', '/');
    const feat = /(?:^|\/)features\/([^/]+)\//.exec(n);
    if (feat) return `feature:${feat[1]}`;
    const shared = /(?:^|\/)shared\/([^/]+)\//.exec(n);
    if (shared) return `shared:${shared[1]}`;
    const core = /(?:^|\/)core\/([^/]+)\//.exec(n);
    if (core) return `core:${core[1]}`;
    if (/(?:^|\/)l10n\/|\.arb$/i.test(n)) return 'l10n';
    if (/(?:^|\/)(?:android|ios|macos|windows|linux|web)\//.test(n)) return 'platform';
    if (/(?:^|\/)(?:openspec|docs)\/|\.md$/i.test(n)) return 'docs';
    return 'root';
  };

  for (const entry of parsedFiles) {
    const n = entry.filePath.replaceAll('\\', '/');
    if (isGeneratedPath(n)) {
      excludedFiles.push({ path: n, reason: 'generated' });
      continue;
    }
    const isTest = isTestPath(n);
    const key = groupKeyFor(n);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ path: n, addedLines: entry.addedLines.size, isTest });
  }

  const reviewBundles = [];
  for (const [key, items] of [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    items.sort((a, b) => (Number(a.isTest) - Number(b.isTest)) || a.path.localeCompare(b.path));
    if (items.length <= maxBundleFiles) {
      reviewBundles.push({
        id: key,
        files: items,
        totalAddedLines: items.reduce((sum, x) => sum + x.addedLines, 0),
      });
    } else {
      for (let i = 0; i < items.length; i += maxBundleFiles) {
        const chunk = items.slice(i, i + maxBundleFiles);
        reviewBundles.push({
          id: `${key}#${Math.floor(i / maxBundleFiles) + 1}`,
          files: chunk,
          totalAddedLines: chunk.reduce((sum, x) => sum + x.addedLines, 0),
        });
      }
    }
  }

  return { reviewBundles, excludedFiles };
}

function parseMergeTreeConflictFiles(output) {
  const conflicts = [];
  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith('CONFLICT')) continue;
    const mergeIn = /CONFLICT\s*\([^)]*\):\s*Merge conflict in\s+(.+)$/i.exec(line);
    if (mergeIn) {
      conflicts.push(mergeIn[1].trim());
      continue;
    }
    const modDel = /CONFLICT\s*\([^)]*\):\s*(.+?)\s+deleted in\s+/i.exec(line);
    if (modDel) {
      conflicts.push(modDel[1].trim());
      continue;
    }
    const genericIn = /CONFLICT\s*\([^)]*\):\s*.*?\bin\s+([^\s]+)$/i.exec(line);
    if (genericIn) {
      conflicts.push(genericIn[1].trim());
    }
  }
  return [...new Set(conflicts)];
}

function isValidGitTreeOid(repoRoot, firstLine) {
  const oid = String(firstLine || '').trim();
  if (!/^([0-9a-f]{40}|[0-9a-f]{64})$/i.test(oid)) return false;
  return tryGit(['cat-file', '-e', `${oid}^{tree}`], repoRoot) !== null;
}

export function checkMergeConflictsDetailed(repoRoot, baseRef, headRef = 'HEAD') {
  if (!baseRef || !headRef) return { status: 'skipped', conflicts: [], warning: null };

  const baseOid = tryGit(['rev-parse', '--verify', '-q', '--end-of-options', `${baseRef}^{commit}`], repoRoot);
  const headOid = tryGit(['rev-parse', '--verify', '-q', '--end-of-options', `${headRef}^{commit}`], repoRoot);
  if (!baseOid || !headOid) {
    return {
      status: 'error',
      conflicts: [],
      warning: `无法解析合并检查提交引用（base=${baseRef}, head=${headRef}），未能预检合并冲突`,
    };
  }

  try {
    const stdout = execFileSync('git', ['merge-tree', '--write-tree', baseOid, headOid], {
      cwd: repoRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const treeOid = stdout.split(/\r?\n/, 1)[0];
    if (!isValidGitTreeOid(repoRoot, treeOid)) {
      return {
        status: 'error',
        conflicts: [],
        warning: `git merge-tree 未返回有效结果树，未能确认与 ${baseRef} 的合并状态`,
      };
    }
    return { status: 'clean', conflicts: [], warning: null };
  } catch (error) {
    const stdout = String(error.stdout || '');
    const stderr = String(error.stderr || '');
    const out = `${stdout}\n${stderr}`;
    if (error.status === 1) {
      const treeOid = stdout.split(/\r?\n/, 1)[0];
      if (isValidGitTreeOid(repoRoot, treeOid)) {
        const conflicts = parseMergeTreeConflictFiles(out);
        return { status: 'conflict', conflicts, warning: null };
      }
      return {
        status: 'error',
        conflicts: [],
        warning: `git merge-tree 返回异常状态（未能生成冲突结果树），未能确认与 ${baseRef} 的合并状态`,
      };
    }
    // Fallback for Git < 2.38 where `git merge-tree --write-tree` is unavailable (exit 129)
    if (error.status === 129) {
      const mergeBase = tryGit(['merge-base', baseOid, headOid], repoRoot);
      if (mergeBase) {
        const legacyOut = tryGit(['merge-tree', mergeBase, baseOid, headOid], repoRoot);
        if (legacyOut !== null) {
          const conflicts = [];
          let lastFile = null;
          for (const line of legacyOut.split(/\r?\n/)) {
            const fileMatch = /^\s+(?:our|their|base)\s+\d+\s+[0-9a-f]+\s+(.+)$/i.exec(line);
            if (fileMatch) lastFile = fileMatch[1].trim();
            if (line.startsWith('+<<<<<<<') && lastFile) conflicts.push(lastFile);
          }
          const unique = [...new Set(conflicts)];
          return { status: unique.length > 0 ? 'conflict' : 'clean', conflicts: unique, warning: null };
        }
      }
    }
    const briefErr = stderr.trim().split(/\r?\n/, 1)[0] || `exit ${error.status ?? 'unknown'}`;
    return {
      status: 'error',
      conflicts: [],
      warning: `git merge-tree 检查失败（${briefErr}），未能预检与 ${baseRef} 的合并冲突`,
    };
  }
}

export function checkMergeConflicts(repoRoot, baseRef, headRef = 'HEAD') {
  return checkMergeConflictsDetailed(repoRoot, baseRef, headRef).conflicts;
}

function hasWebTargetForFile(repoRoot, normalizedFilePath) {
  if (fs.existsSync(path.join(repoRoot, 'web'))) return true;
  const libIdx = normalizedFilePath.indexOf('/lib/');
  if (libIdx > 0) {
    const pkgDir = normalizedFilePath.slice(0, libIdx);
    return fs.existsSync(path.join(repoRoot, pkgDir, 'web'));
  }
  return false;
}

export function runPreCommitGuard({ cwd = process.cwd(), mode = 'branch', baseRef = null, headRef = 'HEAD', targetPath = null, runRepoChecks = true, forceRepoChecks = false, mergeCommitInfo = null } = {}) {
  const repoRoot = tryGit(['rev-parse', '--show-toplevel'], cwd);
  if (!repoRoot) throw new Error(`当前目录不是 Git 仓库：${cwd}`);

  const hasHead = tryGit(['rev-parse', '--verify', 'HEAD'], repoRoot) !== null;
  let effectiveMode = mode;
  let effectiveBaseRef = baseRef;
  let parsedFiles = [];

  let deletedFiles = [];

  if (mode === 'staged') {
    const args = hasHead ? ['diff', '--cached', '-U0', '--diff-filter=ACMRT'] : ['diff', '--cached', '-U0', '--diff-filter=ACMRT', '--root'];
    parsedFiles = parseUnifiedDiffAddedLines(runGit(args, repoRoot));
    if (hasHead) {
      deletedFiles = (tryGit(['diff', '--cached', '--name-only', '--diff-filter=D'], repoRoot) || '').split(/\r?\n/).filter(Boolean);
    }
  } else if (mode === 'range') {
    const left = tryGit(['merge-base', baseRef, headRef], repoRoot) || baseRef;
    parsedFiles = parseUnifiedDiffAddedLines(runGit(['diff', '-U0', '--diff-filter=ACMRT', left, headRef], repoRoot));
    deletedFiles = (tryGit(['diff', '--name-only', '--diff-filter=D', left, headRef], repoRoot) || '').split(/\r?\n/).filter(Boolean);
  } else if (mode === 'path') {
    const resolvedRepoRoot = fs.realpathSync(repoRoot);
    const fromCwd = path.resolve(cwd, targetPath);
    const fromRoot = path.resolve(repoRoot, targetPath);
    const absTarget = fs.existsSync(fromCwd) ? fromCwd : fromRoot;
    if (!fs.existsSync(absTarget)) throw new Error(`路径不存在：${targetPath}`);
    const realTarget = fs.realpathSync(absTarget);
    const relToRoot = path.relative(resolvedRepoRoot, realTarget);
    if (relToRoot.startsWith('..') || path.isAbsolute(relToRoot)) {
      throw new Error(`路径位于当前仓库之外：${targetPath}`);
    }
    const stat = fs.statSync(realTarget);
    const files = stat.isDirectory() ? walkDartFiles(realTarget) : [realTarget];
    parsedFiles = files.map((abs) => {
      const rel = path.relative(resolvedRepoRoot, abs).replaceAll('\\', '/');
      const text = fs.readFileSync(abs, 'utf8');
      const addedLines = new Map();
      text.split(/\r?\n/).forEach((l, i) => addedLines.set(i + 1, l));
      return { filePath: rel, addedLines, preloadedText: text };
    });
  } else if (mode === 'branch') {
    const detectedBase = hasHead ? detectBranchBaseRef(repoRoot) : null;
    if (detectedBase) {
      effectiveBaseRef = detectedBase;
      const left = tryGit(['merge-base', detectedBase, 'HEAD'], repoRoot) || detectedBase;
      parsedFiles = parseUnifiedDiffAddedLines(runGit(['diff', left, '-U0', '--diff-filter=ACMRT'], repoRoot));
      deletedFiles = (tryGit(['diff', left, '--name-only', '--diff-filter=D'], repoRoot) || '').split(/\r?\n/).filter(Boolean);
    } else {
      effectiveMode = 'uncommitted';
      const args = hasHead ? ['diff', 'HEAD', '-U0', '--diff-filter=ACMRT'] : ['diff', '--cached', '-U0', '--diff-filter=ACMRT'];
      parsedFiles = parseUnifiedDiffAddedLines(runGit(args, repoRoot));
      if (hasHead) {
        deletedFiles = (tryGit(['diff', 'HEAD', '--name-only', '--diff-filter=D'], repoRoot) || '').split(/\r?\n/).filter(Boolean);
      }
    }
    const seen = new Set(parsedFiles.map((f) => f.filePath));
    for (const u of collectUntrackedEntries(repoRoot)) {
      if (!seen.has(u.filePath)) parsedFiles.push(u);
    }
  } else {
    const args = hasHead ? ['diff', 'HEAD', '-U0', '--diff-filter=ACMRT'] : ['diff', '--cached', '-U0', '--diff-filter=ACMRT'];
    parsedFiles = parseUnifiedDiffAddedLines(runGit(args, repoRoot));
    if (hasHead) {
      deletedFiles = (tryGit(['diff', 'HEAD', '--name-only', '--diff-filter=D'], repoRoot) || '').split(/\r?\n/).filter(Boolean);
    }
    const seen = new Set(parsedFiles.map((f) => f.filePath));
    for (const u of collectUntrackedEntries(repoRoot)) {
      if (!seen.has(u.filePath)) parsedFiles.push(u);
    }
  }

  const changedPaths = parsedFiles.map((f) => f.filePath);
  const findings = [];
  let nonGeneratedAddedLines = 0;
  let logicAddedLines = 0;
  let coreLogicAddedLines = 0;
  let hasTestChanges = false;
  let hasLogicChanges = false;
  const triggeredDomains = new Set();
  const l3Hits = [];

  for (const entry of parsedFiles) {
    const n = entry.filePath.replaceAll('\\', '/');
    const isTestFile = isTestPath(n);
    if (isTestFile) hasTestChanges = true;

    if (!isGeneratedPath(n)) {
      nonGeneratedAddedLines += entry.addedLines.size;
      if (!isNonLogicDocPath(n)) {
        hasLogicChanges = true;
        if (!isTestFile) logicAddedLines += entry.addedLines.size;
        if (!isAssetsPath(n) && HIGH_RISK_L3_PATTERNS.some((re) => re.test(n))) l3Hits.push(n);
      }
      for (const r of DOMAIN_PATH_RULES) {
        if (r.pattern.test(n)) triggeredDomains.add(r.domain);
      }
      if (isLibPath(n) && /(?<![a-z])(?:controller|notifier|provider|repository|repositories|service|services|payment|auth|live|checkout|wallet|deposit|withdraw)(?![a-z])/i.test(n)) {
        for (const t of entry.addedLines.values()) {
          const s = t.trim();
          if (s && !s.startsWith('//') && !s.startsWith('///')) coreLogicAddedLines += 1;
        }
      }
    }

    const isPlatformConfig = /(^|\/)(?:AndroidManifest\.xml|Info\.plist)$/i.test(n);
    const needText =
      isPlatformConfig ||
      (!isGeneratedPath(n) && n.endsWith('.dart') && !isTestFile);
    const fullText = needText ? (entry.preloadedText ?? readTargetFileContent({ cwd: repoRoot, mode: effectiveMode, headRef, filePath: entry.filePath })) : '';
    const hasWebTarget = hasWebTargetForFile(repoRoot, n);
    if (fullText !== null) {
      if (/\b(?:dart:io|Platform\.is|defaultTargetPlatform|kIsWeb|MethodChannel|EventChannel)\b/.test(fullText)) {
        triggeredDomains.add('PLATFORM');
      }
      findings.push(...analyzeFileChanges({ filePath: entry.filePath, fullText, addedLines: entry.addedLines, hasWebTarget }));
    }
  }

  const parsedMaxLines = Number(process.env.FLR_MAX_DIFF_LINES);
  const maxDiffLines = Number.isFinite(parsedMaxLines) && parsedMaxLines > 0 ? parsedMaxLines : 800;

  if (effectiveMode !== 'path' && coreLogicAddedLines >= 15 && !hasTestChanges) {
    findings.push({
      severity: 'P1',
      ruleId: 'FLR-ARCH-04',
      file: '(diff-summary)',
      line: 1,
      message: `核心状态/业务/服务逻辑净增 ${coreLogicAddedLines} 行，但 test/ 下无任何测试变更。`,
      suggestion: '请为核心路径及至少 1 个失败/乱序/边界反例补充回归测试。',
    });
  }

  if (effectiveMode !== 'path' && logicAddedLines > maxDiffLines) {
    findings.push({
      severity: 'P1',
      ruleId: 'FLR-ARCH-04',
      file: '(diff-summary)',
      line: 1,
      message: `本次非生成业务源码净增 ${logicAddedLines} 行（不含 test/，超过 ${maxDiffLines} 行阈值），极易引发漏审。`,
      suggestion: '建议拆分为更小的原子提交（先重构/底座，后业务功能）；团队可通过环境变量 FLR_MAX_DIFF_LINES 调整阈值。',
    });
  }

  const hasRepoCheckEligibleChanges = hasLogicChanges || changedPaths.some((p) => /\.arb$/i.test(p));
  const shouldRunRepoChecks = forceRepoChecks ? changedPaths.length > 0 : (runRepoChecks && hasRepoCheckEligibleChanges);
  if (shouldRunRepoChecks) findings.push(...runOptionalRepoChecks(repoRoot));

  const mergeCheck = effectiveMode === 'branch' && effectiveBaseRef && hasHead
    ? checkMergeConflictsDetailed(repoRoot, effectiveBaseRef, 'HEAD')
    : effectiveMode === 'range' && effectiveBaseRef && headRef && !mergeCommitInfo
      ? checkMergeConflictsDetailed(repoRoot, effectiveBaseRef, headRef)
      : { status: 'skipped', conflicts: [], warning: null };
  if (mergeCheck.status === 'conflict') {
    const conflictList = mergeCheck.conflicts;
    findings.push({
      severity: 'P0',
      ruleId: 'FLR-MERGE-01',
      file: conflictList[0] || '(merge-conflict)',
      line: 1,
      message: conflictList.length > 0
        ? `与基线 ${effectiveBaseRef} 存在 ${conflictList.length} 个合并冲突文件：${conflictList.slice(0, 5).join(', ')}`
        : `与基线 ${effectiveBaseRef} 存在合并冲突（含修改/删除或树冲突）。`,
      suggestion: `请先合入或 rebase 基线分支 ${effectiveBaseRef} 并解决冲突（含重新生成本地化/代码生成文件）后再提交 PR。`,
    });
  }

  const { reviewBundles, excludedFiles } = buildReviewBundles(parsedFiles);
  const riskTier = l3Hits.length > 0 ? 'L3' : hasLogicChanges ? 'L2' : 'L1';
  const { localDocs, relatedSpecs, projectOverrides } = discoverLocalContext(repoRoot, changedPaths);
  const effectiveHeadRef =
    effectiveMode === 'range'
      ? headRef
      : effectiveMode === 'branch'
        ? (hasHead ? 'HEAD' : 'WORKTREE')
        : effectiveMode === 'staged'
          ? 'INDEX'
          : effectiveMode === 'path'
            ? targetPath
            : 'WORKTREE';

  return {
    repoRoot,
    mode: effectiveMode,
    baseRef: effectiveBaseRef,
    headRef: effectiveHeadRef,
    changedFileCount: changedPaths.length,
    deletedFiles,
    nonGeneratedAddedLines,
    riskTier,
    l3Hits,
    triggeredDomains: [...triggeredDomains].sort(),
    localDocs,
    relatedSpecs,
    projectOverrides,
    repoChecksExecuted: shouldRunRepoChecks,
    reviewBundles,
    excludedFiles,
    ...(mergeCheck.warning ? { warnings: [mergeCheck.warning] } : {}),
    ...(mergeCommitInfo ? { mergeCommitInfo } : {}),
    summary: {
      p0: findings.filter((f) => f.severity === 'P0').length,
      p1: findings.filter((f) => f.severity === 'P1').length,
    },
    findings,
  };
}

function parseCliArgs(argv) {
  const opts = { mode: 'branch', baseRef: null, headRef: 'HEAD', targetPath: null, json: false, runRepoChecks: null, forceRepoChecks: false, mergeCommitInfo: null, cwd: process.cwd() };
  const positionals = [];
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--staged') opts.mode = 'staged';
    else if (a === '--uncommitted' || a === '--working') opts.mode = 'uncommitted';
    else if (a === '--base') { opts.mode = 'range'; opts.baseRef = argv[++i]; }
    else if (a === '--head') opts.headRef = argv[++i];
    else if (a === '--json') opts.json = true;
    else if (a === '--no-repo-checks') { opts.runRepoChecks = false; opts.forceRepoChecks = false; }
    else if (a === '--with-repo-checks') { opts.runRepoChecks = true; opts.forceRepoChecks = true; }
    else if (a === '--repo') opts.cwd = argv[++i];
    else if (a === '-h' || a === '--help') {
      console.log('Usage: flr-review [commit-or-path] [--uncommitted | --staged | --base <ref> [--head <ref>]] [--repo <dir>] [--json] [--with-repo-checks | --no-repo-checks]');
      process.exit(0);
    } else if (a.startsWith('-')) throw new Error(`未知参数：${a}`);
    else positionals.push(a);
  }

  if (positionals.length === 1) {
    const target = positionals[0];
    const absPath = path.resolve(opts.cwd, target);
    if (fs.existsSync(absPath)) {
      opts.mode = 'path';
      opts.targetPath = target;
    } else {
      const range = resolveCommitTarget(opts.cwd, target);
      if (!range) throw new Error(`既不是本地文件/目录，也不是有效的 Git 提交：${target}`);
      opts.mode = 'range';
      opts.baseRef = range.baseRef;
      opts.headRef = range.headRef;
      if (range.isMergeCommit) {
        opts.mergeCommitInfo = {
          mergeCommit: range.mergeCommit,
          parents: range.mergeParents,
        };
      }
    }
  } else if (positionals.length > 1) {
    throw new Error(`最多支持一个位置参数（提交 SHA 或路径），收到：${positionals.join(' ')}`);
  }

  if (opts.runRepoChecks === null) {
    opts.runRepoChecks = opts.mode === 'branch' || opts.mode === 'uncommitted' || opts.mode === 'staged';
  }
  return opts;
}

export function formatHumanReport(report) {
  if (report.changedFileCount === 0) {
    return '[FLR Pre-Commit] 当前没有待审查的变更。';
  }
  const lines = [];
  const { p0, p1 } = report.summary;
  const modeLabel = report.mode === 'branch' && report.baseRef ? `branch (基线: ${report.baseRef})` : report.mode;
  lines.push(`[FLR Pre-Commit] 模式: ${modeLabel} | 风险: ${report.riskTier} | 文件: ${report.changedFileCount} | 非生成新增行: ${report.nonGeneratedAddedLines}`);
  const verdict = p0 > 0
    ? `❌ 存在 ${p0} 项阻塞必须修复${p1 > 0 ? `，${p1} 项建议修复` : ''}`
    : p1 > 0
      ? `⚠️ 无阻塞项，存在 ${p1} 项建议修复`
      : '✅ 无阻塞与建议修复项（Layer 1 通过）';
  lines.push(`[P0: ${p0} | P1: ${p1}] 结论：${verdict}`);
  if (report.triggeredDomains.length > 0) lines.push(`命中审查域: ${report.triggeredDomains.join(', ')}`);
  if (report.projectOverrides.length > 0) lines.push(`本机专属规则: ${report.projectOverrides.join(', ')}`);
  if (report.mergeCommitInfo) {
    const [m1, m2] = report.mergeCommitInfo.parents;
    const shortM = report.mergeCommitInfo.mergeCommit.slice(0, 7);
    lines.push(`ℹ️  合并提交提示：当前对比 parent1..parent2 (${m1.slice(0, 7)}..${m2.slice(0, 7)})；若为将主干合入功能分支，可用：flr-review --base ${m2.slice(0, 7)} --head ${shortM}`);
  }
  if (report.mode === 'range' && report.repoChecksExecuted) lines.push('ℹ️  提示：--with-repo-checks 校验的是当前工作区磁盘现状，而非历史提交快照。');
  if (report.l3Hits.length > 0) lines.push(`⚠️  触达 L3 高危路径: ${report.l3Hits.slice(0, 6).join(', ')}`);
  if (report.findings.length === 0) {
    return lines.join('\n');
  }

  const p0Items = report.findings.filter((f) => f.severity === 'P0');
  const p1Items = report.findings.filter((f) => f.severity !== 'P0');
  const appendSection = (title, items) => {
    if (items.length === 0) return;
    lines.push('', title);
    for (const f of items) {
      lines.push(`  - [${f.ruleId}] ${f.file}:${f.line}`);
      lines.push(`    问题：${f.message}`);
      lines.push(`    建议：${f.suggestion}`);
    }
  };
  appendSection('🔴 阻塞必须修复（P0，修复前禁止提交）:', p0Items);
  appendSection('🟡 建议修复（P1，建议本次确认/修复）:', p1Items);
  return lines.join('\n');
}

function printHumanReport(report) {
  console.log(formatHumanReport(report));
}

const isDirectRun = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href;
if (isDirectRun) {
  try {
    const opts = parseCliArgs(process.argv.slice(2));
    const report = runPreCommitGuard(opts);
    if (opts.json) console.log(JSON.stringify(report, null, 2));
    else printHumanReport(report);
    process.exit(report.summary.p0 > 0 || report.summary.p1 > 0 ? 1 : 0);
  } catch (error) {
    console.error(`[FLR Pre-Commit Error] ${error.message}`);
    process.exit(2);
  }
}
