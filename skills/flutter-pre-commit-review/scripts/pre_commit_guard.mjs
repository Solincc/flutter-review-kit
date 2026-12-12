#!/usr/bin/env node
/**
 * Layer 1 Deterministic Pre-Commit Guard (P0 / P1 only) for Flutter/Dart repositories.
 * Zero external npm dependencies (requires Node.js >= 22).
 *
 * Design principles:
 * - @poteto: move every mechanically enforceable rule into code, not prose.
 * - OpenAI Codex: strict [P0] / [P1] severity levels, strict diff scope, "No findings." when clean.
 * - Anthropic & Gemini: ignore generated files, high precision on changed hunks only.
 *
 * Usage:
 *   flr-review                         # Default: scan uncommitted workspace (staged + unstaged + untracked)
 *   flr-review --staged                # Scan staged index only (right before git commit)
 *   flr-review --base <ref> [--head H] # Scan branch/PR range against base ref
 *   flr-review --json                  # Structured JSON output for Agent Skills
 *   flr-review --no-repo-checks        # Skip optional repo-local extra scripts
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

const GENERATED_PATTERNS = [
  /\.g\.dart$/i,
  /\.freezed\.dart$/i,
  /\.gen\.dart$/i,
  /(^|\/)generated\//i,
  /(^|\/)gen\//i,
  /^third_party\//i,
  /^build\//i,
  /^\.dart_tool\//i,
];

const ALLOWLIST_PATTERN = /(allowlist|baseline)\.(txt|tsv|json|ya?ml)$/i;

const HIGH_RISK_L3_PATTERNS = [
  /core\/network\//i,
  /core\/storage\/database\//i,
  /core\/services\//i,
  /(payment|pay_|checkout|wallet|iap|billing|balance)/i,
  /(auth|token|login|session)/i,
  /(live|rtc|webrtc|surface|player|audio|video_session)/i,
  /uikit\/uikit\.dart$/i,
  /^\.cnb\.yml$/i,
  /^\.github\/workflows\//i,
  /^scripts\//i,
  /^tool\//i,
  /^pubspec\.yaml$/i,
  ALLOWLIST_PATTERN,
];

const DOMAIN_PATH_RULES = [
  { domain: 'ASYNC', pattern: /(controller|notifier|provider|cubit|bloc|pagination|feed|list|search|collection|repository)/i },
  { domain: 'RIV', pattern: /(provider|notifier|controller|page|widget|sheet|view)\.dart$/i },
  { domain: 'MEDIA', pattern: /(live|video|drama|player|audio|surface|webrtc|rtc|camera|scanner|effect|pag|vap)/i },
  { domain: 'PAY_AUTH', pattern: /(pay|payment|order|checkout|wallet|recharge|iap|balance|auth|token|login|account|security|privacy)/i },
  { domain: 'DATA', pattern: /(\/data\/|\/domain\/|dto|mapper|model|repository|datasource|database|drift|cache|api)/i },
  { domain: 'UI', pattern: /(uikit|\/widgets\/|\/pages\/|sheet|dialog|drawer|theme|token|style)/i },
  { domain: 'TEST', pattern: /(^test\/|controller|notifier|repository|service|payment|auth|live)/i },
];

export function isGeneratedPath(filePath) {
  const normalized = filePath.replaceAll('\\', '/');
  return GENERATED_PATTERNS.some((re) => re.test(normalized));
}

export function isNonLogicDocPath(filePath) {
  const normalized = filePath.replaceAll('\\', '/');
  return (
    /\.(md|txt|rst|arb|png|jpg|jpeg|webp|svg|gif|ico|json)$/i.test(normalized) &&
    !ALLOWLIST_PATTERN.test(normalized) &&
    !/package\.json$/i.test(normalized)
  );
}

export function runGit(args, cwd) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

export function tryGit(args, cwd) {
  try {
    return runGit(args, cwd).trim();
  } catch {
    return null;
  }
}

export function parseUnifiedDiffAddedLines(diffText) {
  const files = [];
  let current = null;
  let newLineNum = 0;

  for (const rawLine of diffText.split(/\r?\n/)) {
    if (rawLine.startsWith('diff --git ')) {
      current = null;
      continue;
    }
    if (rawLine.startsWith('+++ ')) {
      const target = rawLine.slice(4).trim();
      if (target === '/dev/null') {
        current = null;
      } else {
        const cleanPath = target.startsWith('b/') ? target.slice(2) : target;
        current = { filePath: cleanPath, addedLines: new Map() };
        files.push(current);
      }
      continue;
    }
    if (!current) continue;
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(rawLine);
    if (hunk) {
      newLineNum = Number.parseInt(hunk[1], 10);
      continue;
    }
    if (rawLine.startsWith('+') && !rawLine.startsWith('+++')) {
      current.addedLines.set(newLineNum, rawLine.slice(1));
      newLineNum += 1;
    } else if (!rawLine.startsWith('-')) {
      newLineNum += 1;
    }
  }
  return files;
}

function stripLineComment(line) {
  let quote = '';
  let escaped = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    const next = i + 1 < line.length ? line[i + 1] : '';
    if (!quote && ch === '/' && next === '/') {
      return line.slice(0, i);
    }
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

function stripStringsAndComments(line) {
  return stripLineComment(line).replace(/'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"/g, '""');
}

function hasInlineSuppression(lines, lineIdx, ruleId) {
  const current = lines[lineIdx] ?? '';
  const prev = lineIdx > 0 ? lines[lineIdx - 1] : '';
  const re = new RegExp(`flr-ignore:\\s*${ruleId}\\s+\\S+`, 'i');
  return re.test(current) || re.test(prev);
}

function extractBraceBody(lines, startLineIdx, openBraceColInStartLine) {
  let depth = 0;
  let started = false;
  const chunks = [];
  const maxEnd = Math.min(lines.length, startLineIdx + 30);

  for (let i = startLineIdx; i < maxEnd; i += 1) {
    const text = stripStringsAndComments(lines[i]);
    const startCol = i === startLineIdx ? Math.max(0, openBraceColInStartLine) : 0;
    for (let c = startCol; c < text.length; c += 1) {
      const ch = text[c];
      if (ch === '{') {
        depth += 1;
        if (!started) {
          started = true;
          continue;
        }
      } else if (ch === '}') {
        depth -= 1;
        if (started && depth === 0) {
          return chunks.join('');
        }
      }
      if (started) chunks.push(ch);
    }
    if (started) chunks.push('\n');
  }
  return null;
}

function findEnclosingBlockEnd(lines, startLineIdx, openCol) {
  let depth = 0;
  let endIdx = startLineIdx;
  for (let j = startLineIdx; j < lines.length; j += 1) {
    const t = stripStringsAndComments(lines[j]);
    const from = j === startLineIdx ? openCol : 0;
    for (let c = from; c < t.length; c += 1) {
      if (t[c] === '{') depth += 1;
      else if (t[c] === '}') depth -= 1;
    }
    endIdx = j;
    if (depth <= 0) break;
  }
  return endIdx;
}

function detectUnmountedAfterAwait({ filePath, lines, addedLines }) {
  const findings = [];
  const fullText = lines.join('\n');
  const isStatefulOrRiverpod =
    /\b(Notifier|AsyncNotifier|StreamNotifier|AutoDispose|State<|ConsumerState<|ConsumerStatefulWidget|WidgetRef|Ref\b|@riverpod)\b/.test(
      fullText,
    );
  if (!isStatefulOrRiverpod) return findings;

  const reportedLines = new Set();
  for (let i = 0; i < lines.length; i += 1) {
    const cleanHeader = stripStringsAndComments(lines[i]);
    if (!/\basync\s*\{/.test(cleanHeader)) continue;
    const openCol = cleanHeader.indexOf('{', cleanHeader.indexOf('async'));
    if (openCol < 0) continue;

    const endIdx = findEnclosingBlockEnd(lines, i, openCol);
    let hasAddedInBlock = false;
    for (let k = i + 1; k <= endIdx; k += 1) {
      if (addedLines.has(k + 1)) {
        hasAddedInBlock = true;
        break;
      }
    }
    if (!hasAddedInBlock) continue;

    let seenAwait = false;
    let mountedGuarded = false;
    let nestedClosureDepth = 0;
    let inArrowCallback = false;

    for (let k = i + 1; k <= endIdx; k += 1) {
      const clean = stripStringsAndComments(lines[k]);
      const lineNo = k + 1;

      // Track nested callback closures `(args) { ... }` (excluding control-flow blocks like if/for/while/switch/catch)
      if (nestedClosureDepth > 0) {
        for (const ch of clean) {
          if (ch === '{') nestedClosureDepth += 1;
          else if (ch === '}') nestedClosureDepth -= 1;
        }
        if (nestedClosureDepth < 0) nestedClosureDepth = 0;
        continue;
      }

      if (inArrowCallback) {
        if (clean.includes(';')) inArrowCallback = false;
        continue;
      }

      if (/\)\s*(?:async\s*)?=>/.test(clean)) {
        if (!clean.includes(';')) inArrowCallback = true;
        continue;
      }

      const nestedFnMatch = /(?:\)|=>)\s*\{/.exec(clean);
      const isControlFlow = /\b(?:if|for|while|switch|catch|else|try|finally)\b/.test(
        clean.slice(0, nestedFnMatch ? nestedFnMatch.index + 1 : clean.length),
      );
      if (nestedFnMatch && !isControlFlow) {
        let delta = 0;
        for (let c = nestedFnMatch.index; c < clean.length; c += 1) {
          if (clean[c] === '{') delta += 1;
          else if (clean[c] === '}') delta -= 1;
        }
        if (delta > 0) {
          nestedClosureDepth = delta;
          continue;
        }
        // Single-line callback `{ ... }` already closed on this line
        if (delta === 0) continue;
      }

      if (/\b(?:ref\.mounted|context\.mounted|!\s*mounted|\bmounted\b)\b/.test(clean)) {
        mountedGuarded = true;
      }

      const usesPostAwaitApi =
        /\bref\.(?:read|invalidate|refresh|listen|watch)\s*\(/.test(clean) ||
        /\bstate\s*=/.test(clean) ||
        /\b(?:Navigator\.of|Navigator\.push|Navigator\.pop|showDialog|showModalBottomSheet|ScaffoldMessenger\.of)\s*\(/.test(
          clean,
        );

      if (
        seenAwait &&
        !mountedGuarded &&
        usesPostAwaitApi &&
        addedLines.has(lineNo) &&
        !reportedLines.has(lineNo) &&
        !hasInlineSuppression(lines, k, 'FLR-RIV-01')
      ) {
        reportedLines.add(lineNo);
        findings.push({
          severity: 'P1',
          ruleId: 'FLR-RIV-01',
          file: filePath,
          line: lineNo,
          message: 'async 方法在 await 后直接访问 ref / state / Navigator / Dialog，存在销毁后继续执行风险。',
          suggestion: '先排查根因：为何任务在页面/Provider 销毁后仍未取消（是否缺 ref.onDispose/CancelToken 或应由 keepAlive/上层会话持有）；不要只为过检查而机械堆砌 if (!mounted) return。',
        });
      }

      if (/\bawait\b/.test(clean)) {
        seenAwait = true;
        mountedGuarded = false;
      }
    }
  }
  return findings;
}

function detectRefWatchInLifecycleOrCallback({ filePath, lines, addedLines }) {
  const findings = [];
  const reported = new Set();

  // 1. Inside initState / dispose / didUpdateWidget blocks
  const lifecycleRe = /\b(?:void\s+)?(initState|dispose|didUpdateWidget)\s*\([^)]*\)\s*(?:async\s*)?\{/;
  for (let i = 0; i < lines.length; i += 1) {
    const clean = stripStringsAndComments(lines[i]);
    const m = lifecycleRe.exec(clean);
    if (!m) continue;
    const openCol = clean.indexOf('{', m.index);
    const endIdx = findEnclosingBlockEnd(lines, i, openCol);
    for (let k = i + 1; k <= endIdx; k += 1) {
      const lineNo = k + 1;
      if (!addedLines.has(lineNo) || reported.has(lineNo)) continue;
      if (/\bref\.watch\s*\(/.test(stripStringsAndComments(lines[k])) && !hasInlineSuppression(lines, k, 'FLR-RIV-06')) {
        reported.add(lineNo);
        findings.push({
          severity: 'P0',
          ruleId: 'FLR-RIV-06',
          file: filePath,
          line: lineNo,
          message: `在 ${m[1]}() 生命周期方法中误用 ref.watch()（会导致异常或非法订阅）。`,
          suggestion: '生命周期与事件回调中必须使用 ref.read()，严禁使用 ref.watch()。',
        });
      }
    }
  }

  // 2. Inside onPressed / onTap / onLongPress / onChanged callback blocks
  const callbackRe = /\b(onPressed|onTap|onLongPress|onChanged|onSubmitted)\s*:\s*(?:\([^)]*\)\s*(?:async\s*)?\{|\([^)]*\)\s*(?:async\s*)?=>)/;
  for (let i = 0; i < lines.length; i += 1) {
    const clean = stripStringsAndComments(lines[i]);
    const m = callbackRe.exec(clean);
    if (!m) continue;
    const lineNo = i + 1;
    // Arrow callback on same line
    if (clean.includes('=>')) {
      if (addedLines.has(lineNo) && !reported.has(lineNo) && /\bref\.watch\s*\(/.test(clean) && !hasInlineSuppression(lines, i, 'FLR-RIV-06')) {
        reported.add(lineNo);
        findings.push({
          severity: 'P0',
          ruleId: 'FLR-RIV-06',
          file: filePath,
          line: lineNo,
          message: `在 ${m[1]} 回调中误用 ref.watch()。`,
          suggestion: '事件回调中应使用 ref.read()，严禁使用 ref.watch()。',
        });
      }
      continue;
    }
    const openCol = clean.indexOf('{', m.index);
    if (openCol < 0) continue;
    const endIdx = findEnclosingBlockEnd(lines, i, openCol);
    for (let k = i; k <= endIdx; k += 1) {
      const ln = k + 1;
      if (!addedLines.has(ln) || reported.has(ln)) continue;
      if (/\bref\.watch\s*\(/.test(stripStringsAndComments(lines[k])) && !hasInlineSuppression(lines, k, 'FLR-RIV-06')) {
        reported.add(ln);
        findings.push({
          severity: 'P0',
          ruleId: 'FLR-RIV-06',
          file: filePath,
          line: ln,
          message: `在 ${m[1]} 回调中误用 ref.watch()。`,
          suggestion: '事件回调中应使用 ref.read()，严禁使用 ref.watch()。',
        });
      }
    }
  }

  return findings;
}

function detectControllerAllocInBuild({ filePath, lines, addedLines }) {
  const findings = [];
  const buildRe = /\bWidget\s+build\s*\([^)]*\)\s*\{/;
  const allocRe = /\b(?:TextEditingController|ScrollController|AnimationController|TabController|PageController|FocusNode)\s*\(/;

  for (let i = 0; i < lines.length; i += 1) {
    const clean = stripStringsAndComments(lines[i]);
    if (!buildRe.test(clean)) continue;
    const openCol = clean.indexOf('{', clean.indexOf('build'));
    const endIdx = findEnclosingBlockEnd(lines, i, openCol);
    for (let k = i + 1; k <= endIdx; k += 1) {
      const lineNo = k + 1;
      if (!addedLines.has(lineNo)) continue;
      const t = stripStringsAndComments(lines[k]);
      // Allow Flutter Hooks `useTextEditingController` / `useScrollController` etc. (already doesn't match word boundary)
      if (allocRe.test(t) && !hasInlineSuppression(lines, k, 'FLR-PERF-01')) {
        findings.push({
          severity: 'P1',
          ruleId: 'FLR-PERF-01',
          file: filePath,
          line: lineNo,
          message: '在 Widget.build() 内直接实例化 Controller / FocusNode（每次重建都会泄露旧实例并丢失焦点/滚动状态）。',
          suggestion: '移至 State.initState() 并配对 dispose()，或在 HookWidget 中改用 useTextEditingController / useScrollController 等 Hook。',
        });
      }
    }
  }
  return findings;
}

function detectApiLoopInBuild({ filePath, lines, addedLines }) {
  const findings = [];
  const buildRe = /\bWidget\s+build\s*\([^)]*\)\s*\{/;
  const directApiCallRe =
    /\b(?:ref\.read\([^)]+\)\.(?:fetch|load|get|post|query|request|refresh)\w*\s*\(|ref\.(?:invalidate|refresh)\s*\()/;
  const callbackStartRe =
    /\b(?:onPressed|onTap|onLongPress|onChanged|onSubmitted|onRefresh|builder|addPostFrameCallback|_runAfterBuild)\s*[:(]|(?:\bref\.|\.\.)listen(?:Manual)?\s*\(/;

  for (let i = 0; i < lines.length; i += 1) {
    const clean = stripStringsAndComments(lines[i]);
    if (!buildRe.test(clean)) continue;
    const openCol = clean.indexOf('{', clean.indexOf('build'));
    const endIdx = findEnclosingBlockEnd(lines, i, openCol);

    for (let k = i + 1; k <= endIdx; k += 1) {
      const lineNo = k + 1;
      if (!addedLines.has(lineNo)) continue;
      const t = stripStringsAndComments(lines[k]);
      if (!directApiCallRe.test(t) || hasInlineSuppression(lines, k, 'FLR-API-LOOP')) continue;

      // Skip if inside an inline event callback or ref.listen callback
      const nearAbove = lines.slice(Math.max(i + 1, k - 12), k + 1).map(stripStringsAndComments).join('\n');
      if (callbackStartRe.test(nearAbove)) continue;

      findings.push({
        severity: 'P0',
        ruleId: 'FLR-API-LOOP',
        file: filePath,
        line: lineNo,
        message: '在 Widget.build() 顶层直接触发接口请求或 ref.invalidate/refresh，极易导致重复请求或无限重建循环。',
        suggestion: '将初始化请求移至 Notifier.build() / initState() 或用户交互回调中，避免在 build() 渲染路径触发副作用。',
      });
    }
  }
  return findings;
}

function detectUnthrottledAsyncNav({ filePath, lines, addedLines }) {
  const findings = [];
  const asyncRe = /\basync\s*\{/;
  const navRe =
    /\b(?:context\.push(?:Named|Replacement)?|context\.go(?:Named)?|GoRouter\.of\([^)]*\)\.(?:push|go)|Navigator\.(?:of\([^)]*\)\.)?push\w*)\s*\(/;
  const guardRe =
    /\b_?(?:isLoading|isSubmitting|isNavigating|isBusy|isPending|inFlight|isLocked|throttle|debounce|canNavigate|loading|navigating|submitting)\b/i;

  for (let i = 0; i < lines.length; i += 1) {
    const cleanHeader = stripStringsAndComments(lines[i]);
    if (!asyncRe.test(cleanHeader)) continue;
    const openCol = cleanHeader.indexOf('{', cleanHeader.indexOf('async'));
    if (openCol < 0) continue;
    const endIdx = findEnclosingBlockEnd(lines, i, openCol);

    let hasAdded = false;
    for (let k = i + 1; k <= endIdx; k += 1) {
      if (addedLines.has(k + 1)) {
        hasAdded = true;
        break;
      }
    }
    if (!hasAdded) continue;

    const blockText = lines.slice(Math.max(0, i - 1), endIdx + 1).map(stripStringsAndComments).join('\n');
    if (guardRe.test(blockText)) continue;

    let seenAwait = false;
    for (let k = i + 1; k <= endIdx; k += 1) {
      const lineNo = k + 1;
      const clean = stripStringsAndComments(lines[k]);
      if (seenAwait && addedLines.has(lineNo) && navRe.test(clean) && !hasInlineSuppression(lines, k, 'FLR-NAV-01')) {
        findings.push({
          severity: 'P1',
          ruleId: 'FLR-NAV-01',
          file: filePath,
          line: lineNo,
          message: 'async 方法在 await 后直接执行路由 push/go 跳转，未检测到防连点状态约束（弱网连续点击会重复入栈）。',
          suggestion: '优先将按钮禁用/加载态直接绑定到控制器的异步状态（如 AsyncValue.isLoading），或在源头交互层统一防重，而非仅靠局部布尔锁打补丁。',
        });
      }
      if (/\bawait\b/.test(clean)) seenAwait = true;
    }
  }
  return findings;
}

function detectResourceLeak({ filePath, fullText, lines, addedLines }) {
  const findings = [];
  const cleanFull = fullText.split(/\r?\n/).map(stripStringsAndComments).join('\n');
  const checks = [
    {
      allocRe: /\bTimer(?:\.periodic)?\s*\(/,
      releaseRe: /\.cancel\s*\(|ref\.onDispose\s*\(/,
      label: 'Timer 未见配对 cancel() / ref.onDispose()',
    },
    {
      allocRe: /\bStreamSubscription\b|\.\s*listen\s*\(/,
      releaseRe: /\.cancel\s*\(|ref\.onDispose\s*\(/,
      label: 'StreamSubscription / .listen() 未见配对 cancel() / ref.onDispose()',
    },
    {
      allocRe: /\bWidgetsBinding\.instance\.addObserver\s*\(/,
      releaseRe: /\bremoveObserver\s*\(/,
      label: 'WidgetsBindingObserver 未见配对 removeObserver()',
    },
    {
      allocRe: /\b(?:TextEditingController|ScrollController|AnimationController|TabController|PageController|FocusNode)\s*\(/,
      releaseRe: /\.dispose\s*\(|ref\.onDispose\s*\(/,
      label: 'Controller / FocusNode 未见配对 dispose()',
    },
  ];

  // Skip Flutter Hooks `use*` files or lines already caught in build()
  for (const [lineNo, rawText] of addedLines.entries()) {
    const idx = lineNo - 1;
    const t = stripStringsAndComments(rawText);
    if (!t || /\buse(?:TextEditing|Scroll|Animation|Tab|Page)?Controller\b/.test(t)) continue;
    if (/(?:\bref\.|\.\.)listen(?:Manual)?\s*\(/.test(t)) continue; // Riverpod ref.listen auto-disposes
    if (hasInlineSuppression(lines, idx, 'FLR-LEAK-01')) continue;

    for (const c of checks) {
      if (c.allocRe.test(t) && !c.releaseRe.test(cleanFull)) {
        findings.push({
          severity: 'P1',
          ruleId: 'FLR-LEAK-01',
          file: filePath,
          line: lineNo,
          message: `潜在内存泄漏：${c.label}。`,
          suggestion: '请在 State.dispose() 或 ref.onDispose() 中成对释放订阅、定时器、Observer 或 Controller。',
        });
        break;
      }
    }
  }
  return findings;
}

function detectRequestStorm({ filePath, lines, addedLines }) {
  const findings = [];
  const fnHeaderRe = /\b(?:Future<[^>]+>|FutureOr<[^>]+>|void)\s+\w+\s*\([^)]*\)\s*(?:async\s*)?\{/;
  const apiCallRe = /\b\w+\.(?:fetch|get|post|put|delete|load|query|request)\w*\s*\(/gi;

  for (let i = 0; i < lines.length; i += 1) {
    const clean = stripStringsAndComments(lines[i]);
    const m = fnHeaderRe.exec(clean);
    if (!m) continue;
    const openCol = clean.indexOf('{', m.index);
    const endIdx = findEnclosingBlockEnd(lines, i, openCol);

    let hasAdded = false;
    for (let k = i + 1; k <= endIdx; k += 1) {
      if (addedLines.has(k + 1)) {
        hasAdded = true;
        break;
      }
    }
    if (!hasAdded || hasInlineSuppression(lines, i, 'FLR-STORM-01')) continue;

    const body = lines.slice(i + 1, endIdx + 1).map(stripStringsAndComments).join('\n');
    const matches = body.match(apiCallRe) || [];
    if (matches.length >= 5) {
      findings.push({
        severity: 'P1',
        ruleId: 'FLR-STORM-01',
        file: filePath,
        line: i + 1,
        message: `单个方法内并发/连续发起了 ${matches.length} 个接口请求（易造成首页/直播间进房请求风暴与弱网拥塞）。`,
        suggestion: '评估合并后端聚合接口，或按首屏渲染优先级分批/按需延迟加载非关键数据。',
      });
    }
  }
  return findings;
}

function detectPatchSmell({ filePath, lines, addedLines }) {
  const findings = [];
  const delayRe = /\bFuture\.delayed\s*\(/;
  const sideEffectRe = /\b(?:setState\s*\(|ref\.(?:read|invalidate|refresh)\s*\(|state\s*=|context\.(?:push|go)|Navigator\.)/;

  for (const [lineNo, rawText] of addedLines.entries()) {
    const idx = lineNo - 1;
    const t = stripStringsAndComments(rawText);
    if (!delayRe.test(t) || hasInlineSuppression(lines, idx, 'FLR-PATCH-01')) continue;
    const windowText = lines.slice(idx, Math.min(lines.length, idx + 4)).map(stripStringsAndComments).join('\n');
    if (sideEffectRe.test(windowText)) {
      findings.push({
        severity: 'P1',
        ruleId: 'FLR-PATCH-01',
        file: filePath,
        line: lineNo,
        message: '使用 Future.delayed() 延时后再改状态/跳路由（典型“打补丁”写法，换个弱网或慢设备必复现时序 Bug）。',
        suggestion: '请找出真正的前置就绪事件（如 Future/Stream 完成、mounted 或状态机转换），不要用硬编码延时掩盖竞态。',
      });
    }
  }
  return findings;
}

function detectGiantFilePatching({ filePath, lines, addedLines }) {
  const findings = [];
  if (lines.length <= 800 || addedLines.size < 15) return findings;

  let addedEpochOrFlagCount = 0;
  let firstFlagLine = 1;
  for (const [lineNo, rawText] of addedLines.entries()) {
    const t = stripStringsAndComments(rawText);
    if (
      /\b_(?:[a-zA-Z0-9_]*(?:Epoch|Generation|InFlight|Disposed|Locked|Pending|Guard))\b/.test(t) ||
      /\bif\s*\(\s*!(?:mounted|ref\.mounted|context\.mounted)\b/.test(t)
    ) {
      if (addedEpochOrFlagCount === 0) firstFlagLine = lineNo;
      addedEpochOrFlagCount += 1;
    }
  }

  if (addedEpochOrFlagCount >= 2) {
    findings.push({
      severity: 'P1',
      ruleId: 'FLR-PATCH-03',
      file: filePath,
      line: firstFlagLine,
      message: `文件已达 ${lines.length} 行，本次又新增 ${addedEpochOrFlagCount} 处局部 epoch/flag/mounted 防御分支（疑似在巨型状态泥潭里继续打补丁）。`,
      suggestion: '优先拆分独立状态机或租约/协调器对象，从源头收敛生命周期，禁止在超 800 行的大文件里持续叠加补丁。',
    });
  }
  return findings;
}

/**
 * Pure deterministic analyzer for a single file's added lines + full text.
 */
export function analyzeFileChanges({ filePath, fullText, addedLines }) {
  const findings = [];
  const normalized = filePath.replaceAll('\\', '/');
  const lines = fullText.split(/\r?\n/);

  // 1. FLR-GEN-01 [P0]: Temporary / backup / real env files
  if (
    /\.(bak|orig|tmp)$/i.test(normalized) ||
    /^reviews\//i.test(normalized) ||
    /(^|\/)\.env\.(dev|pre|prod|local|staging)$/i.test(normalized)
  ) {
    findings.push({
      severity: 'P0',
      ruleId: 'FLR-GEN-01',
      file: normalized,
      line: 1,
      message: '检测到临时备份、评审草稿或真实环境配置文件，严禁提交。',
      suggestion: '移出本次提交，环境配置模板仅维护 .env.example。',
    });
    return findings;
  }

  // 2. FLR-GATE-01 [P0]: Allowlist / baseline expansion
  if (ALLOWLIST_PATTERN.test(normalized)) {
    const addedEntries = [];
    for (const [lineNo, text] of addedLines.entries()) {
      const trimmed = text.trim();
      if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('//')) continue;
      addedEntries.push(lineNo);
    }
    if (addedEntries.length > 0) {
      if (normalized.endsWith('.json')) {
        findings.push({
          severity: 'P0',
          ruleId: 'FLR-GATE-01',
          file: normalized,
          line: addedEntries[0],
          message: `向 JSON 白名单/基线文件新增 ${addedEntries.length} 行豁免配置。`,
          suggestion: '优先修复根因而非扩白名单；确属合规例外须附规格依据、退出条件并经审批。',
        });
      } else {
        for (const lineNo of addedEntries) {
          findings.push({
            severity: 'P0',
            ruleId: 'FLR-GATE-01',
            file: normalized,
            line: lineNo,
            message: '向质量白名单/基线文件新增豁免条目。',
            suggestion: '优先修复根因而非扩白名单；确属合规例外须附规格依据、退出条件并经审批。',
          });
        }
      }
    }
    return findings;
  }

  if (isGeneratedPath(normalized) || !normalized.endsWith('.dart')) {
    return findings;
  }

  const isTestFile =
    normalized.startsWith('test/') || normalized.startsWith('integration_test/') || normalized.endsWith('_test.dart');
  if (isTestFile) return findings;

  const isDemoFile =
    normalized.includes('/uikit/demo/') || normalized.endsWith('_demo.dart') || normalized.endsWith('_mock_data.dart');
  const isLibFile = normalized.startsWith('lib/');
  const isPresentationOrDomain =
    isLibFile && (normalized.includes('/presentation/') || normalized.includes('/domain/'));

  for (const [lineNo, text] of addedLines.entries()) {
    const idx = lineNo - 1;
    const trimmed = text.trim();
    if (!trimmed) continue;

    // FLR-UI-03 [P1]: Bare lint ignore without rationale
    const ignoreMatch = /\/\/\s*ignore(?:_for_file)?:\s*(.+)$/.exec(trimmed);
    if (ignoreMatch) {
      const prevLine = idx > 0 ? lines[idx - 1].trim() : '';
      const hasInlineReason = /(--|—|\s+原因[:：]|\s+because\b)/i.test(ignoreMatch[1]);
      const hasPrevComment = prevLine.startsWith('//') && !prevLine.startsWith('// ignore');
      if (!hasInlineReason && !hasPrevComment && !hasInlineSuppression(lines, idx, 'FLR-UI-03')) {
        findings.push({
          severity: 'P1',
          ruleId: 'FLR-UI-03',
          file: normalized,
          line: lineNo,
          message: '新增 Lint 抑制注释（ignore / ignore_for_file）未说明理由。',
          suggestion: '优先修复 Lint；确需忽略请在上一行或注释末尾补充明确原因（如 `-- reason`）。',
        });
      }
      continue;
    }

    if (trimmed.startsWith('//') || trimmed.startsWith('///') || trimmed.startsWith('*')) {
      continue;
    }

    const codeOnly = stripLineComment(text);
    const codeNoStrings = stripStringsAndComments(text);

    // FLR-ASYNC-07 [P1]: Unsafe raw JSON / Map cast `['x'] as int/double`
    if (
      isLibFile &&
      !isDemoFile &&
      /\[['"][^'"]+['"]\]\s+as\s+(?:int|double)\b/.test(codeOnly) &&
      !hasInlineSuppression(lines, idx, 'FLR-ASYNC-07')
    ) {
      findings.push({
        severity: 'P1',
        ruleId: 'FLR-ASYNC-07',
        file: normalized,
        line: lineNo,
        message: '对 Map/JSON 字段直接使用 `as int` / `as double` 强转（后端返回 String、num 混用或 null 时线上必抛 TypeError）。',
        suggestion: '请使用容错解析方法（如 num.tryParse / 类型安全转换器）处理后端数值字段。',
      });
    }

    // FLR-PATCH-04 [P1]: Empty `setState(() {})` brute-force rebuild
    if (
      isLibFile &&
      !isDemoFile &&
      /\bsetState\s*\(\s*\(\s*\)\s*\{\s*\}\s*\)/.test(codeNoStrings) &&
      !hasInlineSuppression(lines, idx, 'FLR-PATCH-04')
    ) {
      findings.push({
        severity: 'P1',
        ruleId: 'FLR-PATCH-04',
        file: normalized,
        line: lineNo,
        message: '出现空回调 `setState(() {})`（靠外部可变状态和强刷整棵子树掩盖状态流转问题）。',
        suggestion: '请将变化的数据明确收敛到不可变 State 或 Riverpod 状态中，由数据驱动局部重建。',
      });
    }
    const ignoreMatch = /\/\/\s*ignore(?:_for_file)?:\s*(.+)$/.exec(trimmed);
    if (ignoreMatch) {
      const prevLine = idx > 0 ? lines[idx - 1].trim() : '';
      const hasInlineReason = /(--|—|\s+原因[:：]|\s+because\b)/i.test(ignoreMatch[1]);
      const hasPrevComment = prevLine.startsWith('//') && !prevLine.startsWith('// ignore');
      if (!hasInlineReason && !hasPrevComment && !hasInlineSuppression(lines, idx, 'FLR-UI-03')) {
        findings.push({
          severity: 'P1',
          ruleId: 'FLR-UI-03',
          file: normalized,
          line: lineNo,
          message: '新增 Lint 抑制注释（ignore / ignore_for_file）未说明理由。',
          suggestion: '优先修复 Lint；确需忽略请在上一行或注释末尾补充明确原因（如 `-- reason`）。',
        });
      }
      continue;
    }

    if (trimmed.startsWith('//') || trimmed.startsWith('///') || trimmed.startsWith('*')) {
      continue;
    }

    const codeOnly = stripLineComment(text);
    const codeNoStrings = stripStringsAndComments(text);

    // FLR-SEC-01 [P0]: Sensitive credentials in SharedPreferences
    if (
      isLibFile &&
      !/secure/i.test(codeOnly) &&
      /\.(setString|setStringList)\s*\(/.test(codeOnly) &&
      /['"][^'"]*(?:access_?token|refresh_?token|auth_?token|token|password|passwd|secret|private_?key|auth_?code)[^'"]*['"]/i.test(
        codeOnly,
      ) &&
      !hasInlineSuppression(lines, idx, 'FLR-SEC-01')
    ) {
      findings.push({
        severity: 'P0',
        ruleId: 'FLR-SEC-01',
        file: normalized,
        line: lineNo,
        message: '将敏感凭证（Token/密码/密钥）写入明文键值存储（SharedPreferences）。',
        suggestion: '敏感凭证必须使用 FlutterSecureStorage 持久化。',
      });
    }

    // FLR-PAY-03 [P0]: Hardcoded sandbox=true without debug guard
    if (
      isLibFile &&
      /\b\w*sandbox\w*\s*[:=]\s*true\b/i.test(codeNoStrings) &&
      !hasInlineSuppression(lines, idx, 'FLR-PAY-03')
    ) {
      const windowText = lines.slice(Math.max(0, idx - 6), Math.min(lines.length, idx + 2)).join('\n');
      if (!/\b(kDebugMode|assert\s*\(|developerMode|devMode)\b/i.test(windowText)) {
        findings.push({
          severity: 'P0',
          ruleId: 'FLR-PAY-03',
          file: normalized,
          line: lineNo,
          message: '沙箱（sandbox）标志硬编码为 true 且附近缺少 Debug/开发者模式守卫。',
          suggestion: '沙箱开关必须受 kDebugMode 与显式开发者开关共同保护，防止泄漏到正式包。',
        });
      }
    }

    // FLR-DATA-02 [P0]: Production Mock / Fake leftover
    if (
      isLibFile &&
      !isDemoFile &&
      !hasInlineSuppression(lines, idx, 'FLR-DATA-02') &&
      (/\b(?:useMock|enableMock|kEnableMock|isMockEnabled)\s*[:=]\s*true\b/i.test(codeNoStrings) ||
        /\b(?:Mock|Fake)[A-Z][A-Za-z0-9_]*(?:Repository|DataSource|Service|Api|Client)\s*\(/.test(codeNoStrings))
    ) {
      findings.push({
        severity: 'P0',
        ruleId: 'FLR-DATA-02',
        file: normalized,
        line: lineNo,
        message: '生产代码路径新增默认开启的 Mock 开关或 Mock/Fake 实现。',
        suggestion: '请移除生产路径的 Mock 残留，仅保留在 test/ 或 demo/ 中。',
      });
    }

    // FLR-LOG-01 [P1]: Raw print() in production lib/
    if (
      isLibFile &&
      !isDemoFile &&
      /(?:^|[^\w.])print\s*\(/.test(codeNoStrings) &&
      !hasInlineSuppression(lines, idx, 'FLR-LOG-01')
    ) {
      findings.push({
        severity: 'P1',
        ruleId: 'FLR-LOG-01',
        file: normalized,
        line: lineNo,
        message: '生产代码中新增原生 print() 调用。',
        suggestion: '请改用项目统一日志工具（如 Log.d / Log.e），并注意脱敏。',
      });
    }

    // FLR-DATA-01 [P1]: Raw Map in Presentation / Domain
    if (
      isPresentationOrDomain &&
      /\bMap\s*<\s*String\s*,\s*(?:dynamic|Object\?)\s*>/.test(codeNoStrings) &&
      !/\b(?:fromJson|toJson)\b/.test(codeNoStrings) &&
      !hasInlineSuppression(lines, idx, 'FLR-DATA-01')
    ) {
      findings.push({
        severity: 'P1',
        ruleId: 'FLR-DATA-01',
        file: normalized,
        line: lineNo,
        message: 'Presentation / Domain 层新增 raw Map（Map<String, dynamic|Object?>）契约。',
        suggestion: '接口与缓存响应应在 Data 边界转为强类型 DTO / Domain Entity，禁止 raw Map 透传。',
      });
    }

    // FLR-UI-03 [P1]: findChildIndexCallback crash hazard
    if (
      isLibFile &&
      /\bfindChildIndexCallback\s*:/.test(codeNoStrings) &&
      !hasInlineSuppression(lines, idx, 'FLR-UI-03')
    ) {
      findings.push({
        severity: 'P1',
        ruleId: 'FLR-UI-03',
        file: normalized,
        line: lineNo,
        message: '新增 findChildIndexCallback 回调（瀑布流/Sliver 中易触发空断言崩溃）。',
        suggestion: '请确认 key 严格唯一且不会返回越界索引，或评估移除该回调。',
      });
    }

    // FLR-DATA-03 & FLR-PATCH-02 [P1]: Empty catch or token-logging catch (gaming the guard)
    if (isLibFile && /\bcatch\s*\([^)]*\)\s*\{/.test(codeNoStrings) && !hasInlineSuppression(lines, idx, 'FLR-DATA-03')) {
      const catchBody = extractBraceBody(lines, idx, codeNoStrings.indexOf('{'));
      if (catchBody !== null) {
        const cleaned = catchBody
          .replace(/\/\*[\s\S]*?\*\//g, '')
          .replace(/\/\/[^\n]*/g, '')
          .trim();
        if (cleaned.length === 0) {
          findings.push({
            severity: 'P1',
            ruleId: 'FLR-DATA-03',
            file: normalized,
            line: lineNo,
            message: '检测到静默吞异常的空 catch 块。',
            suggestion: '禁止仅靠加一句 Log.d 糊弄通过；请排查为何在此处捕获异常，按契约映射为 Failure/错误态或直接向上抛出。',
          });
        } else if (
          !/\b(?:rethrow|throw\b|state\s*=|return\b|Log\.e\b|Log\.w\b|onError|completer\.completeError)/i.test(cleaned) &&
          /^(?:Log\.d|Log\.i|debugPrint|print)\s*\([^;]*\);?$/.test(cleaned)
        ) {
          findings.push({
            severity: 'P1',
            ruleId: 'FLR-PATCH-02',
            file: normalized,
            line: lineNo,
            message: 'catch 块仅有一句调试打印（疑似为过检查而敷衍补丁，依然吞掉了错误流转）。',
            suggestion: '禁止用 debugPrint/Log.d 假装处理了异常；请真正暴露错误状态、记录错误级别日志并映射失败恢复路径。',
          });
        }
      }
    }
  }

  // Block-scoped deterministic rules for non-demo production lib/ Dart files
  if (isLibFile && !isDemoFile) {
    findings.push(...detectUnmountedAfterAwait({ filePath: normalized, lines, addedLines }));
    findings.push(...detectRefWatchInLifecycleOrCallback({ filePath: normalized, lines, addedLines }));
    findings.push(...detectControllerAllocInBuild({ filePath: normalized, lines, addedLines }));
    findings.push(...detectApiLoopInBuild({ filePath: normalized, lines, addedLines }));
    findings.push(...detectUnthrottledAsyncNav({ filePath: normalized, lines, addedLines }));
    findings.push(...detectResourceLeak({ filePath: normalized, fullText, lines, addedLines }));
    findings.push(...detectRequestStorm({ filePath: normalized, lines, addedLines }));
    findings.push(...detectPatchSmell({ filePath: normalized, lines, addedLines }));
    findings.push(...detectGiantFilePatching({ filePath: normalized, lines, addedLines }));
  }

  return findings;
}

function readTargetFileContent({ cwd, mode, headRef, filePath }) {
  if (mode === 'uncommitted') {
    const abs = path.join(cwd, filePath);
    return fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : null;
  }
  const spec = mode === 'staged' ? `:0:${filePath}` : `${headRef}:${filePath}`;
  return tryGit(['show', spec], cwd);
}

function discoverLocalContext(cwd, changedPaths) {
  const localDocs = [];
  for (const doc of ['REVIEW.md', 'AGENTS.md', 'CONTRIBUTING.md', 'CLEAN_ARCHITECTURE.md']) {
    if (fs.existsSync(path.join(cwd, doc))) localDocs.push(doc);
  }

  const featureNames = new Set();
  for (const p of changedPaths) {
    const m = /features\/([^/]+)\//.exec(p);
    if (m) featureNames.add(m[1].toLowerCase());
  }

  const relatedSpecs = [];
  const specsDir = path.join(cwd, 'openspec', 'specs');
  if (fs.existsSync(specsDir)) {
    const allSpecs = fs.readdirSync(specsDir).filter((name) => !name.startsWith('.') && name !== 'README.md');
    for (const spec of allSpecs) {
      const lower = spec.toLowerCase();
      if ([...featureNames].some((feat) => lower.includes(feat))) {
        relatedSpecs.push(`openspec/specs/${spec}/spec.md`);
      }
    }
  }
  return { localDocs, relatedSpecs: relatedSpecs.slice(0, 12) };
}

function runOptionalRepoChecks(cwd) {
  const extraFindings = [];
  const remoteReadScript = path.join(cwd, 'tool', 'check_component_remote_reads.sh');
  if (fs.existsSync(remoteReadScript)) {
    try {
      execFileSync('bash', [remoteReadScript], {
        cwd,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (error) {
      const out = String(error.stderr || error.stdout || '').trim();
      const firstLine = out.split(/\r?\n/).find((l) => l.includes('ERROR:')) || out.slice(0, 240);
      extraFindings.push({
        severity: 'P0',
        ruleId: 'FLR-N1-01',
        file: 'tool/check_component_remote_reads.sh',
        line: 1,
        message: `仓库组件逐项远端读取门禁失败：${firstLine}`,
        suggestion: '请将列表项/行级远端读取改为页面或会话控制器按页批量读取并注入纯展示组件。',
      });
    }
  }
  return extraFindings;
}

function collectUntrackedEntries(repoRoot) {
  const raw = tryGit(['ls-files', '--others', '--exclude-standard', '-z'], repoRoot);
  if (!raw) return [];
  const entries = [];
  for (const relPath of raw.split('\0').filter(Boolean)) {
    const abs = path.join(repoRoot, relPath);
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) continue;
    // Skip binary or huge (>1MB) untracked files
    const stat = fs.statSync(abs);
    if (stat.size > 1024 * 1024) continue;
    const text = fs.readFileSync(abs, 'utf8');
    if (text.includes('\0')) continue;
    const addedLines = new Map();
    text.split(/\r?\n/).forEach((line, idx) => addedLines.set(idx + 1, line));
    entries.push({ filePath: relPath, addedLines, preloadedText: text });
  }
  return entries;
}

export function runPreCommitGuard({
  cwd = process.cwd(),
  mode = 'uncommitted', // 'uncommitted' | 'staged' | 'range'
  baseRef = null,
  headRef = 'HEAD',
  runRepoChecks = true,
} = {}) {
  const repoRoot = tryGit(['rev-parse', '--show-toplevel'], cwd);
  if (!repoRoot) {
    throw new Error(`当前目录不是 Git 仓库：${cwd}`);
  }

  let parsedFiles = [];
  const hasHeadCommit = tryGit(['rev-parse', '--verify', 'HEAD'], repoRoot) !== null;

  if (mode === 'staged') {
    const diffArgs = hasHeadCommit
      ? ['diff', '--cached', '-U0', '--diff-filter=ACMRT']
      : ['diff', '--cached', '-U0', '--diff-filter=ACMRT', '--root'];
    parsedFiles = parseUnifiedDiffAddedLines(runGit(diffArgs, repoRoot));
  } else if (mode === 'range') {
    const mergeBase = tryGit(['merge-base', baseRef, headRef], repoRoot);
    const left = mergeBase || baseRef;
    parsedFiles = parseUnifiedDiffAddedLines(runGit(['diff', '-U0', '--diff-filter=ACMRT', left, headRef], repoRoot));
  } else {
    // Default pre-commit mode: all uncommitted changes (staged + unstaged + untracked)
    if (hasHeadCommit) {
      parsedFiles = parseUnifiedDiffAddedLines(runGit(['diff', 'HEAD', '-U0', '--diff-filter=ACMRT'], repoRoot));
    } else {
      parsedFiles = parseUnifiedDiffAddedLines(runGit(['diff', '--cached', '-U0', '--diff-filter=ACMRT'], repoRoot));
    }
    const existingSet = new Set(parsedFiles.map((f) => f.filePath));
    for (const untracked of collectUntrackedEntries(repoRoot)) {
      if (!existingSet.has(untracked.filePath)) {
        parsedFiles.push(untracked);
      }
    }
  }

  const changedPaths = parsedFiles.map((f) => f.filePath);
  const findings = [];
  let nonGeneratedAddedLines = 0;
  let coreLogicAddedLines = 0;
  let hasTestChanges = false;
  let hasLogicChanges = false;
  const triggeredDomains = new Set();
  const l3Hits = [];

  for (const entry of parsedFiles) {
    const normalized = entry.filePath.replaceAll('\\', '/');
    if (normalized.startsWith('test/') || normalized.startsWith('integration_test/') || normalized.endsWith('_test.dart')) {
      hasTestChanges = true;
    }

    if (!isGeneratedPath(normalized)) {
      nonGeneratedAddedLines += entry.addedLines.size;
      if (!isNonLogicDocPath(normalized)) {
        hasLogicChanges = true;
        if (!normalized.startsWith('assets/') && HIGH_RISK_L3_PATTERNS.some((re) => re.test(normalized))) {
          l3Hits.push(normalized);
        }
      }
      for (const rule of DOMAIN_PATH_RULES) {
        if (rule.pattern.test(normalized)) triggeredDomains.add(rule.domain);
      }
      if (
        normalized.startsWith('lib/') &&
        /(controller|notifier|provider|repositor|service|payment|auth|live|checkout|wallet)/i.test(normalized)
      ) {
        for (const text of entry.addedLines.values()) {
          const t = text.trim();
          if (t && !t.startsWith('//') && !t.startsWith('///')) coreLogicAddedLines += 1;
        }
      }
    }

    const needsFullText =
      !isGeneratedPath(normalized) &&
      normalized.endsWith('.dart') &&
      !normalized.startsWith('test/') &&
      !normalized.startsWith('integration_test/') &&
      !normalized.endsWith('_test.dart');

    const fullText = needsFullText
      ? (entry.preloadedText ?? readTargetFileContent({ cwd: repoRoot, mode, headRef, filePath: entry.filePath }))
      : '';

    if (fullText !== null) {
      findings.push(
        ...analyzeFileChanges({
          filePath: entry.filePath,
          fullText,
          addedLines: entry.addedLines,
        }),
      );
    }
  }

  // FLR-TEST-02 [P1]: Core logic changed with 0 test files touched
  if (coreLogicAddedLines >= 15 && !hasTestChanges) {
    findings.push({
      severity: 'P1',
      ruleId: 'FLR-TEST-02',
      file: '(diff-summary)',
      line: 1,
      message: `核心状态/业务/服务逻辑净增 ${coreLogicAddedLines} 行，但 test/ 下无任何测试变更。`,
      suggestion: '请为核心路径及至少 1 个失败/乱序/边界反例补充回归测试。',
    });
  }

  // FLR-SIZE-01 [P1]: Oversized commit/diff
  if (nonGeneratedAddedLines > 800) {
    findings.push({
      severity: 'P1',
      ruleId: 'FLR-SIZE-01',
      file: '(diff-summary)',
      line: 1,
      message: `本次非生成源码净增 ${nonGeneratedAddedLines} 行（超过 800 行阈值），极易引发漏审。`,
      suggestion: '建议拆分为更小的原子提交（如先提交纯重构/底座，再提交业务功能）。',
    });
  }

  if (runRepoChecks && hasLogicChanges) {
    findings.push(...runOptionalRepoChecks(repoRoot));
  }

  const riskTier = l3Hits.length > 0 ? 'L3' : hasLogicChanges ? 'L2' : 'L1';
  const p0 = findings.filter((f) => f.severity === 'P0').length;
  const p1 = findings.filter((f) => f.severity === 'P1').length;
  const { localDocs, relatedSpecs } = discoverLocalContext(repoRoot, changedPaths);

  return {
    repoRoot,
    mode,
    baseRef,
    headRef: mode === 'range' ? headRef : mode,
    changedFileCount: changedPaths.length,
    nonGeneratedAddedLines,
    riskTier,
    l3Hits,
    triggeredDomains: [...triggeredDomains].sort(),
    localDocs,
    relatedSpecs,
    summary: { p0, p1 },
    findings,
  };
}

function parseCliArgs(argv) {
  const opts = {
    mode: 'uncommitted',
    baseRef: null,
    headRef: 'HEAD',
    json: false,
    runRepoChecks: true,
    cwd: process.cwd(),
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--staged') {
      opts.mode = 'staged';
    } else if (arg === '--uncommitted' || arg === '--working') {
      opts.mode = 'uncommitted';
    } else if (arg === '--base') {
      opts.mode = 'range';
      opts.baseRef = argv[++i];
    } else if (arg === '--head') {
      opts.headRef = argv[++i];
    } else if (arg === '--json') {
      opts.json = true;
    } else if (arg === '--no-repo-checks') {
      opts.runRepoChecks = false;
    } else if (arg === '--repo') {
      opts.cwd = argv[++i];
    } else if (arg === '-h' || arg === '--help') {
      console.log(
        'Usage: flr-review [--staged | --base <ref> [--head <ref>]] [--json] [--no-repo-checks] [--repo <dir>]',
      );
      process.exit(0);
    } else {
      throw new Error(`未知参数：${arg}`);
    }
  }
  return opts;
}

function printHumanReport(report) {
  if (report.changedFileCount === 0) {
    console.log('[FLR Pre-Commit] 当前没有待审查的变更。');
    return;
  }
  const { p0, p1 } = report.summary;
  console.log(
    `[FLR Pre-Commit] 模式: ${report.mode} | 风险: ${report.riskTier} | 文件: ${report.changedFileCount} | 非生成新增行: ${report.nonGeneratedAddedLines}`,
  );
  console.log(`[P0: ${p0} | P1: ${p1}]`);
  if (report.triggeredDomains.length > 0) {
    console.log(`命中审查域: ${report.triggeredDomains.join(', ')}`);
  }
  if (report.l3Hits.length > 0) {
    console.log(`⚠️  触达 L3 高危路径: ${report.l3Hits.slice(0, 6).join(', ')}`);
  }
  if (report.findings.length === 0) {
    console.log('✅ Layer 1 确定性检查通过（No P0/P1 findings）。');
    return;
  }
  console.log('');
  for (const f of report.findings) {
    console.log(`[${f.severity}][${f.ruleId}] ${f.file}:${f.line}`);
    console.log(`  问题：${f.message}`);
    console.log(`  修复：${f.suggestion}`);
  }
}

const isDirectRun =
  Boolean(process.argv[1]) &&
  import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href;

if (isDirectRun) {
  try {
    const opts = parseCliArgs(process.argv.slice(2));
    const report = runPreCommitGuard(opts);
    if (opts.json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      printHumanReport(report);
    }
    process.exit(report.summary.p0 > 0 || report.summary.p1 > 0 ? 1 : 0);
  } catch (error) {
    console.error(`[FLR Pre-Commit Error] ${error.message}`);
    process.exit(2);
  }
}
