import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { analyzeFileChanges, buildReviewBundles, checkMergeConflicts, checkMergeConflictsDetailed, collapseRepeatedFindings, detectBranchBaseRef, formatHumanReport, getProjectOverrideDir, parseUnifiedDiffAddedLines, resolveCommitTarget, runPreCommitGuard } from './pre_commit_guard.mjs';

function makeAddedMap(text) {
  const map = new Map();
  text.split(/\r?\n/).forEach((line, idx) => map.set(idx + 1, line));
  return map;
}

function initTempGitRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flr-precommit-test-'));
  execFileSync('git', ['init', '-b', 'main'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: dir, stdio: 'ignore' });
  fs.writeFileSync(path.join(dir, 'README.md'), '# Sample\n');
  execFileSync('git', ['add', '-A'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'chore: init'], { cwd: dir, stdio: 'ignore' });
  return dir;
}

test('FLR-SEC-01..04 [P0] catch credentials, unguarded sandbox, prod mock, and allowlist expansion', () => {
  const sec01 = "class A { void f(SharedPreferences p) { p.setString('access_token', 'x'); } }";
  assert.ok(analyzeFileChanges({ filePath: 'lib/a.dart', fullText: sec01, addedLines: makeAddedMap(sec01) }).some((f) => f.ruleId === 'FLR-SEC-01' && f.severity === 'P0'));

  const sec02Bad = 'void f() { final isSandbox = true; }';
  assert.ok(analyzeFileChanges({ filePath: 'lib/p.dart', fullText: sec02Bad, addedLines: makeAddedMap(sec02Bad) }).some((f) => f.ruleId === 'FLR-SEC-02' && f.severity === 'P0'));
  const sec02Good = 'void f() { if (kDebugMode) { final isSandbox = true; } }';
  assert.equal(analyzeFileChanges({ filePath: 'lib/p.dart', fullText: sec02Good, addedLines: makeAddedMap(sec02Good) }).filter((f) => f.ruleId === 'FLR-SEC-02').length, 0);

  const sec03 = 'final r = MockOrderRepository();';
  assert.ok(analyzeFileChanges({ filePath: 'lib/r.dart', fullText: sec03, addedLines: makeAddedMap(sec03) }).some((f) => f.ruleId === 'FLR-SEC-03' && f.severity === 'P0'));

  const sec04 = '# h\nCross-feature|a.dart|b.dart\n';
  assert.equal(analyzeFileChanges({ filePath: 'scripts/architecture_boundary_allowlist.txt', fullText: sec04, addedLines: new Map([[2, 'Cross-feature|a.dart|b.dart']]) })[0].ruleId, 'FLR-SEC-04');
});

test('FLR-ASYNC-01 & FLR-ASYNC-02 [P0] catch build() API calls and lifecycle/callback ref.watch while allowing ref.listen', () => {
  const code = `
class HomePage extends ConsumerStatefulWidget {
  @override
  ConsumerState<HomePage> createState() => _HomePageState();
}
class _HomePageState extends ConsumerState<HomePage> {
  @override
  void initState() {
    super.initState();
    ref.watch(userProvider);
  }
  @override
  Widget build(BuildContext context) {
    ref.read(repoProvider).fetchBanner();
    ref
      ..onDispose(() {})
      ..listen(eventProvider, (_, __) {
        ref.invalidate(membersProvider);
      });
    return ElevatedButton(
      onPressed: () {
        ref.watch(otherProvider);
      },
      child: const Text('Go'),
    );
  }
}
`;
  const findings = analyzeFileChanges({ filePath: 'lib/src/features/home/presentation/pages/home.dart', fullText: code, addedLines: makeAddedMap(code) });
  assert.equal(findings.filter((f) => f.ruleId === 'FLR-ASYNC-01' && f.severity === 'P0').length, 1);
  assert.equal(findings.filter((f) => f.ruleId === 'FLR-ASYNC-02' && f.severity === 'P0').length, 2);
});

test('FLR-ASYNC-03 [P1] catches ref/state after await, passes when guarded or inside nested synchronous callbacks', () => {
  const bad = `
class FeedNotifier extends AsyncNotifier<int> {
  Future<void> reload() async {
    final data = await repo.fetch();
    state = AsyncData(data);
    ref.read(analyticsProvider).track();
  }
}
`;
  assert.equal(analyzeFileChanges({ filePath: 'lib/src/features/feed/feed_notifier.dart', fullText: bad, addedLines: makeAddedMap(bad) }).filter((f) => f.ruleId === 'FLR-ASYNC-03').length, 2);

  const nestedAndGuarded = `
class TicketSheetState extends ConsumerState<TicketSheet> {
  Future<void> open() async {
    final session = await createSession();
    if (!ref.mounted) return;
    final helper = Helper(
      currentAccountId: () => ref.read(userIdProvider),
      onClose: () { ref.read(closedProvider.notifier).state = true; },
    );
    await showGeneralDialog(
      context: context,
      pageBuilder: (dialogCtx, _, __) {
        return PopScope(
          onPopInvokedWithResult: (didPop, _) { Navigator.of(dialogCtx).pop(); },
          child: const SizedBox(),
        );
      },
    );
  }
}
`;
  assert.equal(analyzeFileChanges({ filePath: 'lib/src/features/live/ticket_sheet.dart', fullText: nestedAndGuarded, addedLines: makeAddedMap(nestedAndGuarded) }).filter((f) => f.ruleId === 'FLR-ASYNC-03').length, 0);
});

test('FLR-ASYNC-04 & FLR-ASYNC-05 [P1] catch unthrottled async route push and >=5 API call storm', () => {
  const badNav = 'class C { Future<void> tap(BuildContext context) async { await check(); context.push("/a"); } }';
  assert.equal(analyzeFileChanges({ filePath: 'lib/c.dart', fullText: badNav, addedLines: makeAddedMap(badNav) }).filter((f) => f.ruleId === 'FLR-ASYNC-04').length, 1);

  const goodNav = 'class C { bool _isNavigating = false; Future<void> tap(BuildContext context) async { if (_isNavigating) return; await check(); context.push("/a"); } }';
  assert.equal(analyzeFileChanges({ filePath: 'lib/c.dart', fullText: goodNav, addedLines: makeAddedMap(goodNav) }).filter((f) => f.ruleId === 'FLR-ASYNC-04').length, 0);

  const storm = 'class R { Future<void> enter() async { await Future.wait([a.fetch(), b.fetch(), c.fetch(), d.fetch(), e.fetch()]); } }';
  assert.equal(analyzeFileChanges({ filePath: 'lib/r.dart', fullText: storm, addedLines: makeAddedMap(storm) }).filter((f) => f.ruleId === 'FLR-ASYNC-05').length, 1);
});

test('FLR-ARCH-02 & FLR-ARCH-03 [P1] catch raw Map in presentation/domain and unsafe JSON numeric cast', () => {
  const code = `
class OrderParser {
  final Map<String, dynamic> raw = {};
  int parseAmount(Map<String, dynamic> json) => json['amount'] as int;
}
`;
  const ids = new Set(analyzeFileChanges({ filePath: 'lib/src/features/mall/presentation/order.dart', fullText: code, addedLines: makeAddedMap(code) }).map((f) => f.ruleId));
  assert.ok(ids.has('FLR-ARCH-02'));
  assert.ok(ids.has('FLR-ARCH-03'));
});

test('FLR-PATCH-01..03 [P1] catch resource leaks, empty/debug-only catch, and symptom smells without penalizing valid guards', () => {
  const leakAndCatch = `
class S extends State<StatefulWidget> {
  Timer? _t;
  void init() {
    _t = Timer.periodic(const Duration(seconds: 1), (_) {});
    print('x');
    Future.delayed(const Duration(milliseconds: 200), () { setState(() {}); });
    try { work(); } catch (e) { debugPrint('err'); }
    try { work(); } catch (e) {}
  }
  @override
  Widget build(BuildContext context) {
    final c = TextEditingController();
    // ignore: avoid_dynamic_calls
    return const SizedBox();
  }
}
`;
  const findings = analyzeFileChanges({ filePath: 'lib/s.dart', fullText: leakAndCatch, addedLines: makeAddedMap(leakAndCatch) });
  const ids = new Set(findings.map((f) => f.ruleId));
  assert.ok(ids.has('FLR-PATCH-01'));
  assert.ok(ids.has('FLR-PATCH-02'));
  assert.ok(ids.has('FLR-PATCH-03'));

  // Valid Flutter patterns (empty setState, findChildIndexCallback, and mounted/epoch guards in large files) should NOT auto-fail
  const validPatterns = `
class LargeList extends State<StatefulWidget> {
  void refresh() { setState(() {}); }
  Widget build(BuildContext context) => ListView.custom(
    childrenDelegate: SliverChildBuilderDelegate((_, i) => const SizedBox(), findChildIndexCallback: (_) => 0),
  );
}
`;
  assert.equal(analyzeFileChanges({ filePath: 'lib/list.dart', fullText: validPatterns, addedLines: makeAddedMap(validPatterns) }).filter((f) => f.ruleId === 'FLR-PATCH-03').length, 0);

  const padding = Array.from({ length: 805 }, (_, i) => `// line ${i}`).join('\n');
  const addedChunk = ['int _extraEpoch = 0;', 'bool _extraInFlight = false;', ...Array.from({ length: 14 }, (_, i) => `final v${i} = ${i};`)].join('\n');
  const addedMap = new Map();
  addedChunk.split('\n').forEach((line, idx) => addedMap.set(806 + idx, line));
  assert.equal(analyzeFileChanges({ filePath: 'lib/giant.dart', fullText: `${padding}\n${addedChunk}\n`, addedLines: addedMap }).filter((f) => f.ruleId === 'FLR-PATCH-04').length, 0);
});

test('collapseRepeatedFindings groups >3 hits of same rule in same file to prevent alert fatigue', () => {
  const raw = Array.from({ length: 6 }, (_, i) => ({ severity: 'P1', ruleId: 'FLR-ASYNC-03', file: 'lib/a.dart', line: i + 1, message: 'msg', suggestion: 'sug' }));
  const collapsed = collapseRepeatedFindings(raw, 3);
  assert.equal(collapsed.length, 3);
  assert.ok(collapsed[2].message.includes('另有 3 处同类问题'));
});

test('Pre-commit default mode scans staged + unstaged + untracked files before git commit', () => {
  const dir = initTempGitRepo();
  try {
    const file = path.join(dir, 'lib/src/features/auth/data/token_cache.dart');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "class TokenCache { void save(SharedPreferences p) { p.setString('refresh_token', 'abc'); } }\n");

    const report = runPreCommitGuard({ cwd: dir, mode: 'uncommitted', runRepoChecks: false });
    assert.equal(report.changedFileCount, 1);
    assert.equal(report.summary.p0, 1);
    assert.equal(report.findings[0].ruleId, 'FLR-SEC-01');

    execFileSync('git', ['add', '-A'], { cwd: dir, stdio: 'ignore' });
    const staged = runPreCommitGuard({ cwd: dir, mode: 'staged', runRepoChecks: false });
    assert.equal(staged.summary.p0, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('parseUnifiedDiffAddedLines parses multi-hunk unified diff accurately', () => {
  const diff = ['diff --git a/lib/a.dart b/lib/a.dart', '--- a/lib/a.dart', '+++ b/lib/a.dart', '@@ -10,0 +11,2 @@', '+final a = 1;', '+final b = 2;'].join('\n');
  const parsed = parseUnifiedDiffAddedLines(diff);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].addedLines.get(11), 'final a = 1;');
  assert.equal(parsed[0].addedLines.get(12), 'final b = 2;');
});

test('Project-local overrides under FLR_PROJECTS_DIR load extra_rules.md and execute extra_checks.sh', () => {
  const dir = initTempGitRepo();
  const overridesRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'flr-projects-'));
  const prevEnv = process.env.FLR_PROJECTS_DIR;
  process.env.FLR_PROJECTS_DIR = overridesRoot;

  try {
    const projectOverrideDir = path.join(overridesRoot, path.basename(dir));
    fs.mkdirSync(projectOverrideDir, { recursive: true });
    const rulesPath = path.join(projectOverrideDir, 'extra_rules.md');
    const checksPath = path.join(projectOverrideDir, 'extra_checks.sh');
    fs.writeFileSync(rulesPath, '# Local extra rule\n');
    fs.writeFileSync(checksPath, '#!/usr/bin/env bash\necho "ERROR: local check failed" >&2\nexit 1\n');

    const dartFile = path.join(dir, 'lib/main.dart');
    fs.mkdirSync(path.dirname(dartFile), { recursive: true });
    fs.writeFileSync(dartFile, 'void main() {}\n');

    const report = runPreCommitGuard({ cwd: dir, mode: 'uncommitted', runRepoChecks: true });
    assert.equal(report.projectOverrides.length, 1);
    assert.ok(report.findings.some((f) => f.ruleId === 'FLR-ARCH-01' && f.severity === 'P0'));
  } finally {
    if (prevEnv === undefined) delete process.env.FLR_PROJECTS_DIR;
    else process.env.FLR_PROJECTS_DIR = prevEnv;
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(overridesRoot, { recursive: true, force: true });
  }
});

test('FLR-PLAT-01 & FLR-PLAT-02 catch Web dart:io/Platform.isIOS, Manifest hazards, and UI MethodChannel', () => {
  const dartCode = `
import 'dart:io';
class BadPage extends StatelessWidget {
  void callNative() {
    final ch = MethodChannel('custom/channel');
    if (Platform.isIOS) ch.invokeMethod('ping');
  }
}
`;
  const dartFindings = analyzeFileChanges({
    filePath: 'lib/src/features/home/presentation/bad_page.dart',
    fullText: dartCode,
    addedLines: makeAddedMap(dartCode),
    hasWebTarget: true,
  });
  assert.equal(dartFindings.filter((f) => f.ruleId === 'FLR-PLAT-01').length, 2);
  assert.equal(dartFindings.filter((f) => f.ruleId === 'FLR-PLAT-02' && f.severity === 'P0').length, 1);

  const manifest = `
<manifest>
  <application android:usesCleartextTraffic="true">
    <activity android:name=".DeepLinkActivity">
      <intent-filter><action android:name="android.intent.action.VIEW"/></intent-filter>
    </activity>
  </application>
</manifest>
`;
  const manifestFindings = analyzeFileChanges({
    filePath: 'android/app/src/main/AndroidManifest.xml',
    fullText: manifest,
    addedLines: makeAddedMap(manifest),
  });
  assert.equal(manifestFindings.filter((f) => f.ruleId === 'FLR-PLAT-01' && f.severity === 'P0').length, 2);

  const plist = `
<dict>
  <key>NSAllowsArbitraryLoads</key>
  <true/>
</dict>
`;
  assert.equal(
    analyzeFileChanges({
      filePath: 'ios/Runner/Info.plist',
      fullText: plist,
      addedLines: makeAddedMap(plist),
    }).filter((f) => f.ruleId === 'FLR-PLAT-01' && f.severity === 'P0').length,
    1,
  );
});

test('resolveCommitTarget & path mode support one-arg commit/PR and directory scanning', () => {
  const dir = initTempGitRepo();
  try {
    const f = path.join(dir, 'lib/bad.dart');
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, "class A { void s(SharedPreferences p) { p.setString('access_token', 'x'); } }\n");
    execFileSync('git', ['add', '-A'], { cwd: dir, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'feat: bad commit'], { cwd: dir, stdio: 'ignore' });
    const tip = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim();

    const target = resolveCommitTarget(dir, tip);
    assert.ok(target && target.baseRef && target.headRef === tip);

    const pathReport = runPreCommitGuard({ cwd: dir, mode: 'path', targetPath: 'lib', runRepoChecks: false });
    assert.equal(pathReport.summary.p0, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('getProjectOverrideDir resolves main repo name for differently-named linked worktrees and falls back for custom/non-git dirs', () => {
  const mainRepo = initTempGitRepo();
  const wtParent = fs.mkdtempSync(path.join(os.tmpdir(), 'flr-wt-parent-'));
  const linkedWt = path.join(wtParent, 'totally-different-worktree-name');
  const bareParent = fs.mkdtempSync(path.join(os.tmpdir(), 'flr-bare-parent-'));
  const bareRepo = path.join(bareParent, 'custom-repo.git');
  const bareWt = path.join(bareParent, 'bare-checkout-name');
  const nonGitDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flr-non-git-'));
  const overridesRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'flr-projects-wt-'));
  const prevEnv = process.env.FLR_PROJECTS_DIR;
  process.env.FLR_PROJECTS_DIR = overridesRoot;

  try {
    execFileSync('git', ['worktree', 'add', '-b', 'feat/wt-test', linkedWt], { cwd: mainRepo, stdio: 'ignore' });
    assert.equal(getProjectOverrideDir(linkedWt), path.join(overridesRoot, path.basename(mainRepo)));

    const projectOverrideDir = path.join(overridesRoot, path.basename(mainRepo));
    fs.mkdirSync(projectOverrideDir, { recursive: true });
    const rulesPath = path.join(projectOverrideDir, 'extra_rules.md');
    const checksPath = path.join(projectOverrideDir, 'extra_checks.sh');
    fs.writeFileSync(rulesPath, '# Worktree rule\n');
    fs.writeFileSync(checksPath, '#!/usr/bin/env bash\necho "ERROR: OVERLAY_DOC_PROBE" >&2\nexit 1\n', { mode: 0o644 });

    const wtDart = path.join(linkedWt, 'lib/wt_sample.dart');
    fs.mkdirSync(path.dirname(wtDart), { recursive: true });
    fs.writeFileSync(wtDart, 'void main() {}\n');

    const defaultPathReport = runPreCommitGuard({ cwd: linkedWt, mode: 'path', targetPath: 'lib/wt_sample.dart', runRepoChecks: false });
    assert.deepEqual(defaultPathReport.projectOverrides, [rulesPath]);
    assert.equal(defaultPathReport.findings.some((f) => f.message.includes('OVERLAY_DOC_PROBE')), false);

    const checkedPathReport = runPreCommitGuard({ cwd: linkedWt, mode: 'path', targetPath: 'lib/wt_sample.dart', runRepoChecks: true });
    assert.deepEqual(checkedPathReport.projectOverrides, [rulesPath]);
    assert.ok(checkedPathReport.findings.some((f) => f.ruleId === 'FLR-ARCH-01' && f.file === checksPath && f.message.includes('OVERLAY_DOC_PROBE')));

    // Custom common dir name (bare repo ending in .git instead of /.git) falls back to checkout basename
    execFileSync('git', ['clone', '--bare', mainRepo, bareRepo], { stdio: 'ignore' });
    execFileSync('git', ['worktree', 'add', '--detach', bareWt], { cwd: bareRepo, stdio: 'ignore' });
    assert.equal(getProjectOverrideDir(bareWt), path.join(overridesRoot, path.basename(bareWt)));

    // Non-git directory falls back to basename
    assert.equal(getProjectOverrideDir(nonGitDir), path.join(overridesRoot, path.basename(nonGitDir)));
  } finally {
    if (prevEnv === undefined) delete process.env.FLR_PROJECTS_DIR;
    else process.env.FLR_PROJECTS_DIR = prevEnv;
    try { execFileSync('git', ['worktree', 'remove', '--force', linkedWt], { cwd: mainRepo, stdio: 'ignore' }); } catch {}
    fs.rmSync(mainRepo, { recursive: true, force: true });
    fs.rmSync(wtParent, { recursive: true, force: true });
    fs.rmSync(bareParent, { recursive: true, force: true });
    fs.rmSync(nonGitDir, { recursive: true, force: true });
    fs.rmSync(overridesRoot, { recursive: true, force: true });
  }
});

test('UP-01: .arb-only changes run extra_checks.sh (auto & forceRepoChecks) without triggering FLR-ARCH-04 >800 lines', () => {
  const dir = initTempGitRepo();
  const overridesRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'flr-projects-arb-'));
  const prevEnv = process.env.FLR_PROJECTS_DIR;
  process.env.FLR_PROJECTS_DIR = overridesRoot;

  try {
    const projectOverrideDir = path.join(overridesRoot, path.basename(dir));
    fs.mkdirSync(projectOverrideDir, { recursive: true });
    fs.writeFileSync(
      path.join(projectOverrideDir, 'extra_checks.sh'),
      '#!/usr/bin/env bash\necho "ERROR: l10n strict failed" >&2\nexit 1\n',
      { mode: 0o644 },
    );

    const arbPath = path.join(dir, 'lib/src/l10n/app_zh.arb');
    fs.mkdirSync(path.dirname(arbPath), { recursive: true });
    const entries = Array.from({ length: 850 }, (_, i) => `  "k_${i}": "值_${i}"`).join(',\n');
    fs.writeFileSync(arbPath, `{\n${entries}\n}\n`);

    const uncommittedReport = runPreCommitGuard({ cwd: dir, mode: 'uncommitted', runRepoChecks: true });
    assert.equal(uncommittedReport.repoChecksExecuted, true);
    assert.ok(uncommittedReport.findings.some((f) => f.ruleId === 'FLR-ARCH-01' && f.message.includes('l10n strict failed')));
    assert.equal(uncommittedReport.findings.some((f) => f.ruleId === 'FLR-ARCH-04'), false);

    const forcedPathReport = runPreCommitGuard({
      cwd: dir,
      mode: 'path',
      targetPath: 'lib/src/l10n/app_zh.arb',
      runRepoChecks: true,
      forceRepoChecks: true,
    });
    assert.equal(forcedPathReport.repoChecksExecuted, true);
    assert.ok(forcedPathReport.findings.some((f) => f.ruleId === 'FLR-ARCH-01' && f.message.includes('l10n strict failed')));
    assert.equal(forcedPathReport.findings.some((f) => f.ruleId === 'FLR-ARCH-04'), false);
  } finally {
    if (prevEnv === undefined) delete process.env.FLR_PROJECTS_DIR;
    else process.env.FLR_PROJECTS_DIR = prevEnv;
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(overridesRoot, { recursive: true, force: true });
  }
});

test('UP-03: extra_checks.sh failure preserves stdout file:line details alongside stderr summary', () => {
  const dir = initTempGitRepo();
  const overridesRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'flr-projects-out-'));
  const prevEnv = process.env.FLR_PROJECTS_DIR;
  process.env.FLR_PROJECTS_DIR = overridesRoot;

  try {
    const projectOverrideDir = path.join(overridesRoot, path.basename(dir));
    fs.mkdirSync(projectOverrideDir, { recursive: true });
    fs.writeFileSync(
      path.join(projectOverrideDir, 'extra_checks.sh'),
      [
        '#!/usr/bin/env bash',
        'echo "  - lib/src/a.dart:12: Cross-feature dependency."',
        'echo "Architecture boundaries failed with exit code 1." >&2',
        'exit 1',
      ].join('\n'),
      { mode: 0o644 },
    );

    const dartFile = path.join(dir, 'lib/src/a.dart');
    fs.mkdirSync(path.dirname(dartFile), { recursive: true });
    fs.writeFileSync(dartFile, 'void a() {}\n');

    const report = runPreCommitGuard({ cwd: dir, mode: 'uncommitted', runRepoChecks: true });
    const checkFinding = report.findings.find((f) => f.ruleId === 'FLR-ARCH-01');
    assert.ok(checkFinding);
    assert.ok(checkFinding.message.includes('Architecture boundaries failed'));
    assert.ok(checkFinding.message.includes('lib/src/a.dart:12'));
  } finally {
    if (prevEnv === undefined) delete process.env.FLR_PROJECTS_DIR;
    else process.env.FLR_PROJECTS_DIR = prevEnv;
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(overridesRoot, { recursive: true, force: true });
  }
});

test('UP-05: path mode resolves relative paths from repository subdirectories', () => {
  const dir = initTempGitRepo();
  try {
    const subDir = path.join(dir, 'lib/sub');
    fs.mkdirSync(subDir, { recursive: true });
    fs.writeFileSync(
      path.join(subDir, 'bad.dart'),
      "class Bad { void save(SharedPreferences p) { p.setString('access_token', 'x'); } }\n",
    );

    const report = runPreCommitGuard({ cwd: subDir, mode: 'path', targetPath: 'bad.dart', runRepoChecks: false });
    assert.equal(report.changedFileCount, 1);
    assert.equal(report.summary.p0, 1);
    assert.equal(report.findings[0].ruleId, 'FLR-SEC-01');
    assert.equal(report.findings[0].file, 'lib/sub/bad.dart');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('resolveCommitTarget identifies merge commits and exposes both parents for reverse-merge guidance', () => {
  const dir = initTempGitRepo();
  try {
    execFileSync('git', ['checkout', '-b', 'feat/a'], { cwd: dir, stdio: 'ignore' });
    fs.writeFileSync(path.join(dir, 'a.txt'), 'a\n');
    execFileSync('git', ['add', '-A'], { cwd: dir, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'feat: a'], { cwd: dir, stdio: 'ignore' });
    const featTip = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim();

    execFileSync('git', ['checkout', 'main'], { cwd: dir, stdio: 'ignore' });
    fs.writeFileSync(path.join(dir, 'b.txt'), 'b\n');
    execFileSync('git', ['add', '-A'], { cwd: dir, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'feat: b'], { cwd: dir, stdio: 'ignore' });
    const mainTip = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim();

    execFileSync('git', ['merge', '--no-ff', 'feat/a', '-m', 'merge feat/a'], { cwd: dir, stdio: 'ignore' });
    const mergeTip = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim();

    const target = resolveCommitTarget(dir, mergeTip);
    assert.equal(target.isMergeCommit, true);
    assert.equal(target.mergeCommit, mergeTip);
    assert.deepEqual(target.mergeParents, [mainTip, featTip]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('formatHumanReport groups P0 blocking must-fix items before P1 suggested fixes and prints concise verdict', () => {
  const mixedText = formatHumanReport({
    mode: 'uncommitted',
    riskTier: 'L2',
    changedFileCount: 2,
    nonGeneratedAddedLines: 20,
    triggeredDomains: ['ASYNC'],
    projectOverrides: [],
    l3Hits: [],
    summary: { p0: 1, p1: 1 },
    findings: [
      { severity: 'P1', ruleId: 'FLR-ASYNC-04', file: 'lib/a.dart', line: 10, message: 'p1 msg', suggestion: 'p1 sug' },
      { severity: 'P0', ruleId: 'FLR-SEC-01', file: 'lib/b.dart', line: 20, message: 'p0 msg', suggestion: 'p0 sug' },
    ],
  });
  assert.ok(mixedText.includes('存在 1 项阻塞必须修复，1 项建议修复'));
  const p0Idx = mixedText.indexOf('🔴 阻塞必须修复');
  const p1Idx = mixedText.indexOf('🟡 建议修复');
  assert.ok(p0Idx > 0 && p1Idx > p0Idx);
  assert.ok(mixedText.indexOf('FLR-SEC-01') < mixedText.indexOf('FLR-ASYNC-04'));

  const cleanText = formatHumanReport({
    mode: 'uncommitted',
    riskTier: 'L1',
    changedFileCount: 1,
    nonGeneratedAddedLines: 5,
    triggeredDomains: [],
    projectOverrides: [],
    l3Hits: [],
    summary: { p0: 0, p1: 0 },
    findings: [],
  });
  assert.ok(cleanText.includes('✅ 无阻塞与建议修复项'));
});

test('Default branch mode auto-detects base branch (e.g. dev/2.0.0) and scans committed + uncommitted + untracked changes', () => {
  const dir = initTempGitRepo();
  try {
    // Advance dev/2.0.0 ahead of main
    execFileSync('git', ['checkout', '-b', 'dev/2.0.0'], { cwd: dir, stdio: 'ignore' });
    fs.writeFileSync(path.join(dir, 'lib_base.txt'), 'base\n');
    execFileSync('git', ['add', '-A'], { cwd: dir, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'chore: dev 2.0.0 base'], { cwd: dir, stdio: 'ignore' });

    // Sitting directly on dev/2.0.0 should NOT diff against main; falls back to uncommitted
    assert.equal(detectBranchBaseRef(dir), null);
    const onBaseReport = runPreCommitGuard({ cwd: dir, runRepoChecks: false });
    assert.equal(onBaseReport.mode, 'uncommitted');
    assert.equal(onBaseReport.changedFileCount, 0);

    // Branch feature/deposit from dev/2.0.0
    execFileSync('git', ['checkout', '-b', 'feature/deposit'], { cwd: dir, stdio: 'ignore' });

    // 1) Committed-but-not-PR change
    const committedFile = path.join(dir, 'lib/committed_bad.dart');
    fs.mkdirSync(path.dirname(committedFile), { recursive: true });
    fs.writeFileSync(committedFile, "class C { void s(SharedPreferences p) { p.setString('access_token', 'x'); } }\n");
    execFileSync('git', ['add', '-A'], { cwd: dir, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'feat: add committed file'], { cwd: dir, stdio: 'ignore' });

    // 2) Untracked uncommitted change
    const untrackedFile = path.join(dir, 'lib/untracked_bad.dart');
    fs.writeFileSync(untrackedFile, "class U { void s(SharedPreferences p) { p.setString('refresh_token', 'y'); } }\n");

    assert.equal(detectBranchBaseRef(dir), 'dev/2.0.0');
    const report = runPreCommitGuard({ cwd: dir, runRepoChecks: false });
    assert.equal(report.mode, 'branch');
    assert.equal(report.baseRef, 'dev/2.0.0');
    assert.equal(report.changedFileCount, 2);
    assert.equal(report.summary.p0, 2);
    assert.ok(report.findings.some((f) => f.file === 'lib/committed_bad.dart'));
    assert.ok(report.findings.some((f) => f.file === 'lib/untracked_bad.dart'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('FLR-ARCH-04 excludes test/ lines, skips commit-size warnings in path mode, and respects FLR_MAX_DIFF_LINES', () => {
  const dir = initTempGitRepo();
  const prevMax = process.env.FLR_MAX_DIFF_LINES;
  try {
    // 900 lines in test/ should NOT trigger FLR-ARCH-04 >800 lines
    const bigTest = path.join(dir, 'test/big_test.dart');
    fs.mkdirSync(path.dirname(bigTest), { recursive: true });
    fs.writeFileSync(bigTest, Array.from({ length: 900 }, (_, i) => `final t${i} = ${i};`).join('\n') + '\n');
    const testOnlyReport = runPreCommitGuard({ cwd: dir, mode: 'uncommitted', runRepoChecks: false });
    assert.equal(testOnlyReport.findings.some((f) => f.ruleId === 'FLR-ARCH-04'), false);

    // 850 lines in lib/ triggers FLR-ARCH-04 in uncommitted mode, NOT in path mode, and respects FLR_MAX_DIFF_LINES
    const bigLib = path.join(dir, 'lib/big_service.dart');
    fs.mkdirSync(path.dirname(bigLib), { recursive: true });
    fs.writeFileSync(bigLib, Array.from({ length: 850 }, (_, i) => `final v${i} = ${i};`).join('\n') + '\n');

    const pathReport = runPreCommitGuard({ cwd: dir, mode: 'path', targetPath: 'lib/big_service.dart', runRepoChecks: false });
    assert.equal(pathReport.findings.some((f) => f.ruleId === 'FLR-ARCH-04'), false);

    delete process.env.FLR_MAX_DIFF_LINES;
    const defaultDiffReport = runPreCommitGuard({ cwd: dir, mode: 'uncommitted', runRepoChecks: false });
    assert.ok(defaultDiffReport.findings.some((f) => f.ruleId === 'FLR-ARCH-04' && f.message.includes('800')));

    process.env.FLR_MAX_DIFF_LINES = '1000';
    const raisedLimitReport = runPreCommitGuard({ cwd: dir, mode: 'uncommitted', runRepoChecks: false });
    assert.equal(raisedLimitReport.findings.some((f) => f.ruleId === 'FLR-ARCH-04'), false);
  } finally {
    if (prevMax === undefined) delete process.env.FLR_MAX_DIFF_LINES;
    else process.env.FLR_MAX_DIFF_LINES = prevMax;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('FLR-NAV-02 & FLR-INPUT-01 catch PopScope direct Navigator.pop bypass and blind formatter stripping', () => {
  const popCode = `
class RechargePage extends StatelessWidget {
  Widget build(BuildContext context) {
    return PopScope(
      canPop: !_submitting,
      child: AppBar(onBack: () => Navigator.pop(context)),
    );
  }
}
`;
  const popFindings = analyzeFileChanges({
    filePath: 'lib/src/features/pay/presentation/recharge_page.dart',
    fullText: popCode,
    addedLines: makeAddedMap(popCode),
  });
  assert.equal(popFindings.filter((f) => f.ruleId === 'FLR-NAV-02').length, 1);

  const formatterCode = `
class AmountFormatter extends TextInputFormatter {
  TextEditingValue formatEditUpdate(TextEditingValue oldValue, TextEditingValue newValue) {
    final cleaned = newValue.text.replaceAll(RegExp(r'[\\s,]'), '');
    return TextEditingValue(text: cleaned);
  }
}
`;
  const fmtFindings = analyzeFileChanges({
    filePath: 'lib/src/features/pay/presentation/amount_formatter.dart',
    fullText: formatterCode,
    addedLines: makeAddedMap(formatterCode),
  });
  assert.equal(fmtFindings.filter((f) => f.ruleId === 'FLR-INPUT-01').length, 1);

  const denyCode = `
class PayInput extends StatelessWidget {
  Widget build(BuildContext context) {
    return TextField(inputFormatters: [FilteringTextInputFormatter.deny(RegExp(r'[,，\\s]'))]);
  }
}
`;
  const denyFindings = analyzeFileChanges({
    filePath: 'lib/src/features/pay/presentation/pay_input.dart',
    fullText: denyCode,
    addedLines: makeAddedMap(denyCode),
  });
  assert.equal(denyFindings.filter((f) => f.ruleId === 'FLR-INPUT-01').length, 1);

  const safeGroupedFormatterCode = `
class SafeAmountFormatter extends TextInputFormatter {
  static final RegExp _grouped = RegExp(r'^\\d{1,3}(?:,\\d{3})+(?:\\.\\d{0,2})?\$');
  TextEditingValue formatEditUpdate(TextEditingValue oldValue, TextEditingValue newValue) {
    final text = newValue.text;
    if (text.contains(RegExp(r'\\s'))) return oldValue;
    if (_grouped.hasMatch(text)) {
      final plain = text.replaceAll(',', '');
      return TextEditingValue(text: plain);
    }
    return newValue;
  }
}
`;
  const safeFmtFindings = analyzeFileChanges({
    filePath: 'lib/src/features/pay/presentation/safe_amount_formatter.dart',
    fullText: safeGroupedFormatterCode,
    addedLines: makeAddedMap(safeGroupedFormatterCode),
  });
  assert.equal(safeFmtFindings.filter((f) => f.ruleId === 'FLR-INPUT-01').length, 0);
});

test('FLR-ASYNC-03 recognizes same-file mounted helper guards and still flags helpers missing mounted', () => {
  const safeController = `
class DepositController extends Notifier<int> {
  int _gen = 0;
  Future<void> refresh() async {
    final gen = ++_gen;
    final v = await fetchValue();
    if (!_isCurrent(gen)) return;
    state = v;
  }
  bool _isCurrent(int gen) =>
      ref.mounted && _gen == gen;
}
`;
  const safeFindings = analyzeFileChanges({
    filePath: 'lib/src/features/pay/presentation/deposit_controller.dart',
    fullText: safeController,
    addedLines: makeAddedMap(safeController),
  });
  assert.equal(safeFindings.filter((f) => f.ruleId === 'FLR-ASYNC-03').length, 0);

  const unsafeController = `
class DepositController extends Notifier<int> {
  int _gen = 0;
  Future<void> refresh() async {
    final gen = ++_gen;
    final v = await fetchValue();
    if (!_isCurrent(gen)) return;
    state = v;
  }
  bool _isCurrent(int gen) => _gen == gen;
}
`;
  const unsafeFindings = analyzeFileChanges({
    filePath: 'lib/src/features/pay/presentation/deposit_controller.dart',
    fullText: unsafeController,
    addedLines: makeAddedMap(unsafeController),
  });
  assert.equal(unsafeFindings.filter((f) => f.ruleId === 'FLR-ASYNC-03').length, 1);
});

test('FLR-MERGE-01 detects merge conflicts against base branch via git merge-tree and buildReviewBundles groups files', () => {
  const dir = initTempGitRepo();
  try {
    fs.writeFileSync(path.join(dir, 'app_zh.arb'), '{\n  "a": "1"\n}\n');
    execFileSync('git', ['add', '-A'], { cwd: dir, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'chore: add arb'], { cwd: dir, stdio: 'ignore' });

    execFileSync('git', ['checkout', '-b', 'feat/conflict'], { cwd: dir, stdio: 'ignore' });
    fs.writeFileSync(path.join(dir, 'app_zh.arb'), '{\n  "a": "feat"\n}\n');
    execFileSync('git', ['add', '-A'], { cwd: dir, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'feat: edit arb'], { cwd: dir, stdio: 'ignore' });

    execFileSync('git', ['checkout', 'main'], { cwd: dir, stdio: 'ignore' });
    fs.writeFileSync(path.join(dir, 'app_zh.arb'), '{\n  "a": "main"\n}\n');
    execFileSync('git', ['add', '-A'], { cwd: dir, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'main: edit arb'], { cwd: dir, stdio: 'ignore' });

    execFileSync('git', ['checkout', 'feat/conflict'], { cwd: dir, stdio: 'ignore' });
    const conflicts = checkMergeConflicts(dir, 'main', 'HEAD');
    assert.deepEqual(conflicts, ['app_zh.arb']);

    const report = runPreCommitGuard({ cwd: dir, runRepoChecks: false });
    assert.ok(report.findings.some((f) => f.ruleId === 'FLR-MERGE-01' && f.severity === 'P0' && f.file === 'app_zh.arb'));
    assert.ok(Array.isArray(report.reviewBundles) && report.reviewBundles.length >= 1);

    const { reviewBundles, excludedFiles } = buildReviewBundles([
      { filePath: 'lib/src/features/pay/page.dart', addedLines: new Map([[1, 'a']]) },
      { filePath: 'lib/src/features/pay/controller.g.dart', addedLines: new Map([[1, 'b']]) },
      { filePath: 'test/src/features/pay/page_test.dart', addedLines: new Map([[1, 'c']]) },
    ]);
    assert.equal(excludedFiles.length, 1);
    assert.equal(reviewBundles.length, 1);
    assert.equal(reviewBundles[0].id, 'feature:pay');
    assert.equal(reviewBundles[0].files.length, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Audit regressions: multiline SEC-01/ARCH-03, monorepo paths, diff edge cases, platform exemptions, domain boundaries, and PATCH-01 count parity', () => {
  // 1. Multiline FLR-SEC-01 & FLR-ARCH-03 + benign token_guide_seen exemption
  const secCode = `
class Store {
  Future<void> save(SharedPreferences prefs, String token, Map<String, dynamic> json) async {
    await prefs.setString(
      'refresh_token',
      token,
    );
    await prefs.setString('token_guide_seen', 'true');
    final n = json['count']
      as int;
  }
}
`;
  const secFindings = analyzeFileChanges({
    filePath: 'apps/mobile/lib/src/auth/store.dart',
    fullText: secCode,
    addedLines: makeAddedMap(secCode),
  });
  assert.equal(secFindings.filter((f) => f.ruleId === 'FLR-SEC-01').length, 1);
  assert.equal(secFindings.filter((f) => f.ruleId === 'FLR-ARCH-03').length, 1);

  // 2. Monorepo sub-package test helper not scanned as production code
  const monorepoTestFindings = analyzeFileChanges({
    filePath: 'apps/mobile/test/support/fakes.dart',
    fullText: secCode,
    addedLines: makeAddedMap(secCode),
  });
  assert.equal(monorepoTestFindings.length, 0);

  // 3. Diff parser: "\ No newline at end of file" line accuracy & quoted path unescaping
  const diffWithNoNewline = [
    'diff --git "a/lib/my dir/a.dart" "b/lib/my dir/a.dart"',
    '--- "a/lib/my dir/a.dart"',
    '+++ "b/lib/my dir/a.dart"',
    '@@ -1 +1 @@',
    '-final oldVal = 1;',
    '\\ No newline at end of file',
    '+final newVal = 2;',
    '\\ No newline at end of file',
  ].join('\n');
  const parsedDiff = parseUnifiedDiffAddedLines(diffWithNoNewline);
  assert.equal(parsedDiff.length, 1);
  assert.equal(parsedDiff[0].filePath, 'lib/my dir/a.dart');
  assert.equal(parsedDiff[0].addedLines.get(1), 'final newVal = 2;');
  assert.equal(parsedDiff[0].addedLines.has(2), false);

  // 4. Platform rules: debug AndroidManifest exempts cleartext; Info.plist checks only first tag after NSAllowsArbitraryLoads
  const debugManifest = '<application android:usesCleartextTraffic="true" />';
  assert.equal(
    analyzeFileChanges({
      filePath: 'android/app/src/debug/AndroidManifest.xml',
      fullText: debugManifest,
      addedLines: makeAddedMap(debugManifest),
    }).filter((f) => f.ruleId === 'FLR-PLAT-01').length,
    0,
  );
  assert.equal(
    analyzeFileChanges({
      filePath: 'android/app/src/main/AndroidManifest.xml',
      fullText: debugManifest,
      addedLines: makeAddedMap(debugManifest),
    }).filter((f) => f.ruleId === 'FLR-PLAT-01').length,
    1,
  );

  const safePlist = [
    '<dict>',
    '  <key>NSAllowsArbitraryLoads</key>',
    '  <false/>',
    '  <key>OtherFlag</key>',
    '  <true/>',
    '</dict>',
  ].join('\n');
  assert.equal(
    analyzeFileChanges({
      filePath: 'ios/Runner/Info.plist',
      fullText: safePlist,
      addedLines: makeAddedMap(safePlist),
    }).filter((f) => f.ruleId === 'FLR-PLAT-01').length,
    0,
  );

  // 5. FLR-PATCH-01: 2 distinct Timer fields with only 1 cancel() is flagged; 1 reused field passes
  const twoTimersOneCancel = `
class Polling {
  Timer? _t1;
  Timer? _t2;
  void start() {
    _t1 = Timer(Duration.zero, () {});
    _t2 = Timer(Duration.zero, () {});
  }
  void dispose() {
    _t1?.cancel();
  }
}
`;
  assert.ok(
    analyzeFileChanges({
      filePath: 'lib/src/polling.dart',
      fullText: twoTimersOneCancel,
      addedLines: makeAddedMap(twoTimersOneCancel),
    }).some((f) => f.ruleId === 'FLR-PATCH-01'),
  );

  // 6. Tight domain/L3 word boundaries & monorepo web target
  const dir = initTempGitRepo();
  try {
    const subFile = path.join(dir, 'apps/mobile/lib/src/features/home/presentation/pages/author_border_page.dart');
    fs.mkdirSync(path.dirname(subFile), { recursive: true });
    fs.mkdirSync(path.join(dir, 'apps/mobile/web'), { recursive: true });
    fs.writeFileSync(subFile, "import 'dart:io';\nclass AuthorBorderPage {}\n");

    const report = runPreCommitGuard({ cwd: dir, mode: 'uncommitted', runRepoChecks: false });
    assert.equal(report.riskTier, 'L2');
    assert.equal(report.triggeredDomains.includes('MEDIA'), false);
    assert.equal(report.triggeredDomains.includes('PAY_AUTH'), false);
    assert.equal(report.triggeredDomains.includes('TEST'), false);
    assert.ok(report.findings.some((f) => f.ruleId === 'FLR-PLAT-01'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('v4.1 hardening: FLR-MERGE-01 modify/delete & invalid ref, FLR-ASYNC-06 forEach(async), tightened FLR-ASYNC-05, and deletedFiles', () => {
  // 1. FLR-ASYNC-06 catches Iterable.forEach with async callback, allows for-in await
  const badForEach = `
Future<void> saveAll(List<int> items) async {
  items.forEach((item) async {
    await save(item);
  });
}
`;
  assert.equal(
    analyzeFileChanges({ filePath: 'lib/save.dart', fullText: badForEach, addedLines: makeAddedMap(badForEach) }).filter((f) => f.ruleId === 'FLR-ASYNC-06').length,
    1,
  );
  const goodForIn = `
Future<void> saveAll(List<int> items) async {
  for (final item in items) {
    await save(item);
  }
}
`;
  assert.equal(
    analyzeFileChanges({ filePath: 'lib/save.dart', fullText: goodForIn, addedLines: makeAddedMap(goodForIn) }).filter((f) => f.ruleId === 'FLR-ASYNC-06').length,
    0,
  );

  // 2. FLR-ASYNC-05 ignores local prefs.getString() calls, still catches remote API storms
  const localPrefs = `
Future<void> hydrate(SharedPreferences prefs) async {
  final a = prefs.getString('a');
  final b = prefs.getString('b');
  final c = prefs.getString('c');
  final d = prefs.getString('d');
  final e = prefs.getString('e');
}
`;
  assert.equal(
    analyzeFileChanges({ filePath: 'lib/prefs.dart', fullText: localPrefs, addedLines: makeAddedMap(localPrefs) }).filter((f) => f.ruleId === 'FLR-ASYNC-05').length,
    0,
  );

  // 3. FLR-MERGE-01 detects modify/delete conflicts & rejects invalid refs as error (never silent clean) + deletedFiles tracking
  const dir = initTempGitRepo();
  try {
    fs.writeFileSync(path.join(dir, 'shared.txt'), 'v1\n');
    execFileSync('git', ['add', '-A'], { cwd: dir, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'chore: add shared'], { cwd: dir, stdio: 'ignore' });

    execFileSync('git', ['checkout', '-b', 'feat/delete-file'], { cwd: dir, stdio: 'ignore' });
    fs.rmSync(path.join(dir, 'shared.txt'));
    execFileSync('git', ['add', '-A'], { cwd: dir, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'chore: delete shared'], { cwd: dir, stdio: 'ignore' });

    execFileSync('git', ['checkout', 'main'], { cwd: dir, stdio: 'ignore' });
    fs.writeFileSync(path.join(dir, 'shared.txt'), 'v2-main\n');
    execFileSync('git', ['add', '-A'], { cwd: dir, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'main: modify shared'], { cwd: dir, stdio: 'ignore' });

    execFileSync('git', ['checkout', 'feat/delete-file'], { cwd: dir, stdio: 'ignore' });

    const modDel = checkMergeConflictsDetailed(dir, 'main', 'HEAD');
    assert.equal(modDel.status, 'conflict');
    assert.deepEqual(modDel.conflicts, ['shared.txt']);

    const invalidRef = checkMergeConflictsDetailed(dir, 'missing-ref-xyz', 'HEAD');
    assert.equal(invalidRef.status, 'error');
    assert.ok(invalidRef.warning && invalidRef.warning.includes('missing-ref-xyz'));

    const report = runPreCommitGuard({ cwd: dir, mode: 'range', baseRef: 'main', headRef: 'HEAD', runRepoChecks: false });
    assert.ok(report.findings.some((f) => f.ruleId === 'FLR-MERGE-01' && f.severity === 'P0'));
    assert.deepEqual(report.deletedFiles, ['shared.txt']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
