import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { analyzeFileChanges, parseUnifiedDiffAddedLines, runPreCommitGuard } from './pre_commit_guard.mjs';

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

test('FLR-GATE-01 [P0] catches new allowlist entries (text and grouped JSON)', () => {
  const txtFindings = analyzeFileChanges({
    filePath: 'scripts/architecture_boundary_allowlist.txt',
    fullText: '# header\nCross-feature|a.dart|b.dart\n',
    addedLines: new Map([[2, 'Cross-feature|a.dart|b.dart']]),
  });
  assert.equal(txtFindings.length, 1);
  assert.equal(txtFindings[0].severity, 'P0');
  assert.equal(txtFindings[0].ruleId, 'FLR-GATE-01');

  const jsonFindings = analyzeFileChanges({
    filePath: 'scripts/color_allowlist.json',
    fullText: '{\n  "a": 1,\n  "b": 2\n}\n',
    addedLines: new Map([
      [2, '  "a": 1,'],
      [3, '  "b": 2'],
    ]),
  });
  assert.equal(jsonFindings.length, 1);
  assert.equal(jsonFindings[0].severity, 'P0');
});

test('FLR-SEC-01 [P0] blocks storing token in SharedPreferences', () => {
  const code = `
class AuthStore {
  Future<void> save(SharedPreferences prefs, String value) async {
    await prefs.setString('access_token', value);
  }
}
`;
  const findings = analyzeFileChanges({
    filePath: 'lib/src/features/auth/data/auth_store.dart',
    fullText: code,
    addedLines: makeAddedMap(code),
  });
  assert.ok(findings.some((f) => f.ruleId === 'FLR-SEC-01' && f.severity === 'P0'));
});

test('FLR-PAY-03 [P0] blocks unguarded sandbox=true and passes when guarded by kDebugMode', () => {
  const bad = 'void f() {\n  final isSandbox = true;\n}\n';
  assert.ok(
    analyzeFileChanges({
      filePath: 'lib/src/features/payment/pay.dart',
      fullText: bad,
      addedLines: makeAddedMap(bad),
    }).some((f) => f.ruleId === 'FLR-PAY-03' && f.severity === 'P0'),
  );

  const good = 'void f() {\n  if (kDebugMode) {\n    final isSandbox = true;\n  }\n}\n';
  assert.equal(
    analyzeFileChanges({
      filePath: 'lib/src/features/payment/pay.dart',
      fullText: good,
      addedLines: makeAddedMap(good),
    }).filter((f) => f.ruleId === 'FLR-PAY-03').length,
    0,
  );
});

test('FLR-RIV-01 [P1] catches ref/state after await without mounted and passes when guarded', () => {
  const bad = `
class FeedNotifier extends AsyncNotifier<int> {
  Future<void> reload() async {
    final data = await repo.fetch();
    state = AsyncData(data);
    ref.read(analyticsProvider).track();
  }
}
`;
  assert.equal(
    analyzeFileChanges({
      filePath: 'lib/src/features/feed/presentation/controllers/feed_notifier.dart',
      fullText: bad,
      addedLines: makeAddedMap(bad),
    }).filter((f) => f.ruleId === 'FLR-RIV-01' && f.severity === 'P1').length,
    2,
  );

  const good = `
class FeedNotifier extends AsyncNotifier<int> {
  Future<void> reload() async {
    final data = await repo.fetch();
    if (!ref.mounted) return;
    state = AsyncData(data);
  }
}
`;
  assert.equal(
    analyzeFileChanges({
      filePath: 'lib/src/features/feed/presentation/controllers/feed_notifier.dart',
      fullText: good,
      addedLines: makeAddedMap(good),
    }).filter((f) => f.ruleId === 'FLR-RIV-01').length,
    0,
  );
});

test('FLR-RIV-06 [P0] catches ref.watch() in initState and onPressed callbacks', () => {
  const code = `
class DemoWidget extends ConsumerStatefulWidget {
  @override
  ConsumerState<DemoWidget> createState() => _DemoWidgetState();
}
class _DemoWidgetState extends ConsumerState<DemoWidget> {
  @override
  void initState() {
    super.initState();
    final u = ref.watch(userProvider);
  }
  @override
  Widget build(BuildContext context) {
    final ok = ref.watch(userProvider);
    return GestureDetector(
      onTap: () {
        final bad = ref.watch(otherProvider);
      },
    );
  }
}
`;
  const findings = analyzeFileChanges({
    filePath: 'lib/src/features/demo/presentation/widgets/demo_widget.dart',
    fullText: code,
    addedLines: makeAddedMap(code),
  }).filter((f) => f.ruleId === 'FLR-RIV-06' && f.severity === 'P0');
  assert.equal(findings.length, 2);
});

test('FLR-PERF-01 [P1] catches controller allocation inside Widget.build() and allows hooks', () => {
  const code = `
class SearchBarWidget extends HookWidget {
  @override
  Widget build(BuildContext context) {
    final ok = useTextEditingController();
    final bad = TextEditingController();
    return const SizedBox();
  }
}
`;
  const findings = analyzeFileChanges({
    filePath: 'lib/src/features/search/presentation/widgets/search_bar.dart',
    fullText: code,
    addedLines: makeAddedMap(code),
  }).filter((f) => f.ruleId === 'FLR-PERF-01' && f.severity === 'P1');
  assert.equal(findings.length, 1);
});

test('FLR-LOG-01, FLR-DATA-01, FLR-DATA-03, FLR-UI-03 catch print, raw Map, empty catch, findChildIndexCallback, bare ignore', () => {
  const code = `
class DemoPage {
  final Map<String, dynamic> payload = {};
  void load() {
    print('debug');
    try {
      doWork();
    } catch (e) {
      // swallow
    }
  }
  void list() {
    // ignore: avoid_dynamic_calls
    final d = SliverChildBuilderDelegate(
      (_, i) => const SizedBox(),
      findChildIndexCallback: (k) => null,
    );
  }
}
`;
  const ids = new Set(
    analyzeFileChanges({
      filePath: 'lib/src/features/square/presentation/pages/demo_page.dart',
      fullText: code,
      addedLines: makeAddedMap(code),
    }).map((f) => f.ruleId),
  );
  assert.ok(ids.has('FLR-LOG-01'));
  assert.ok(ids.has('FLR-DATA-01'));
  assert.ok(ids.has('FLR-DATA-03'));
  assert.ok(ids.has('FLR-UI-03'));
});

test('Pre-commit default mode scans staged + unstaged + untracked files before git commit', () => {
  const dir = initTempGitRepo();
  try {
    // Untracked new Dart file with P0 violation
    const untrackedFile = path.join(dir, 'lib/src/features/auth/data/token_cache.dart');
    fs.mkdirSync(path.dirname(untrackedFile), { recursive: true });
    fs.writeFileSync(
      untrackedFile,
      "class TokenCache {\n  Future<void> save(SharedPreferences prefs) async {\n    await prefs.setString('refresh_token', 'abc');\n  }\n}\n",
    );

    const report = runPreCommitGuard({ cwd: dir, mode: 'uncommitted', runRepoChecks: false });
    assert.equal(report.changedFileCount, 1);
    assert.equal(report.summary.p0, 1);
    assert.equal(report.findings[0].ruleId, 'FLR-SEC-01');

    // Staged-only mode does not see unstaged/untracked file until git add
    const stagedBefore = runPreCommitGuard({ cwd: dir, mode: 'staged', runRepoChecks: false });
    assert.equal(stagedBefore.changedFileCount, 0);

    execFileSync('git', ['add', '-A'], { cwd: dir, stdio: 'ignore' });
    const stagedAfter = runPreCommitGuard({ cwd: dir, mode: 'staged', runRepoChecks: false });
    assert.equal(stagedAfter.changedFileCount, 1);
    assert.equal(stagedAfter.summary.p0, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('parseUnifiedDiffAddedLines parses multi-hunk unified diff accurately', () => {
  const diff = [
    'diff --git a/lib/a.dart b/lib/a.dart',
    '--- a/lib/a.dart',
    '+++ b/lib/a.dart',
    '@@ -10,0 +11,2 @@',
    '+final a = 1;',
    '+final b = 2;',
  ].join('\n');
  const parsed = parseUnifiedDiffAddedLines(diff);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].addedLines.get(11), 'final a = 1;');
  assert.equal(parsed[0].addedLines.get(12), 'final b = 2;');
});

test('FLR-API-LOOP [P0] catches direct API/invalidate calls in Widget.build() and allows inside onPressed', () => {
  const code = `
class HomePage extends ConsumerWidget {
  @override
  Widget build(BuildContext context, WidgetRef ref) {
    ref.read(homeRepoProvider).fetchBanner();
    ref.invalidate(userProvider);
    return ElevatedButton(
      onPressed: () {
        ref.invalidate(userProvider);
      },
      child: const Text('Refresh'),
    );
  }
}
`;
  const findings = analyzeFileChanges({
    filePath: 'lib/src/features/home/presentation/pages/home_page.dart',
    fullText: code,
    addedLines: makeAddedMap(code),
  }).filter((f) => f.ruleId === 'FLR-API-LOOP' && f.severity === 'P0');
  assert.equal(findings.length, 2);
});

test('FLR-NAV-01 [P1] catches unthrottled async route push and passes when guarded by isSubmitting', () => {
  const bad = `
class EntryCard extends StatelessWidget {
  Future<void> onTapCard(BuildContext context) async {
    final ok = await checkPermission();
    if (!context.mounted) return;
    if (ok) context.push('/detail');
  }
}
`;
  assert.equal(
    analyzeFileChanges({
      filePath: 'lib/src/features/home/presentation/widgets/entry_card.dart',
      fullText: bad,
      addedLines: makeAddedMap(bad),
    }).filter((f) => f.ruleId === 'FLR-NAV-01' && f.severity === 'P1').length,
    1,
  );

  const good = `
class EntryCard extends StatefulWidget {
  bool _isNavigating = false;
  Future<void> onTapCard(BuildContext context) async {
    if (_isNavigating) return;
    _isNavigating = true;
    try {
      final ok = await checkPermission();
      if (!context.mounted) return;
      if (ok) context.push('/detail');
    } finally {
      _isNavigating = false;
    }
  }
}
`;
  assert.equal(
    analyzeFileChanges({
      filePath: 'lib/src/features/home/presentation/widgets/entry_card.dart',
      fullText: good,
      addedLines: makeAddedMap(good),
    }).filter((f) => f.ruleId === 'FLR-NAV-01').length,
    0,
  );
});

test('FLR-LEAK-01 [P1] catches Timer / StreamSubscription / Observer without cancel or dispose', () => {
  const bad = `
class LiveBannerState extends State<LiveBanner> {
  Timer? _timer;
  @override
  void initState() {
    super.initState();
    _timer = Timer.periodic(const Duration(seconds: 1), (_) {});
    WidgetsBinding.instance.addObserver(this);
  }
}
`;
  const badFindings = analyzeFileChanges({
    filePath: 'lib/src/features/live/presentation/widgets/live_banner.dart',
    fullText: bad,
    addedLines: makeAddedMap(bad),
  }).filter((f) => f.ruleId === 'FLR-LEAK-01' && f.severity === 'P1');
  assert.equal(badFindings.length, 2);

  const good = `
class LiveBannerState extends State<LiveBanner> {
  Timer? _timer;
  @override
  void initState() {
    super.initState();
    _timer = Timer.periodic(const Duration(seconds: 1), (_) {});
    WidgetsBinding.instance.addObserver(this);
  }
  @override
  void dispose() {
    _timer?.cancel();
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }
}
`;
  assert.equal(
    analyzeFileChanges({
      filePath: 'lib/src/features/live/presentation/widgets/live_banner.dart',
      fullText: good,
      addedLines: makeAddedMap(good),
    }).filter((f) => f.ruleId === 'FLR-LEAK-01').length,
    0,
  );
});

test('FLR-STORM-01 [P1] catches >= 5 API requests fired inside a single initialization method', () => {
  const storm = `
class LiveRoomInit {
  Future<void> enterRoom() async {
    await Future.wait([
      roomApi.fetchInfo(),
      giftApi.fetchList(),
      userApi.fetchProfile(),
      rankApi.fetchBoard(),
      configApi.fetchSwitch(),
    ]);
  }
}
`;
  const findings = analyzeFileChanges({
    filePath: 'lib/src/features/live/presentation/controllers/live_room_init.dart',
    fullText: storm,
    addedLines: makeAddedMap(storm),
  }).filter((f) => f.ruleId === 'FLR-STORM-01' && f.severity === 'P1');
  assert.equal(findings.length, 1);
});

test('FLR-PATCH-01 [P1] catches Future.delayed used as a timing band-aid before state/navigation', () => {
  const patchCode = `
class SheetHelper {
  void openNext(BuildContext context) {
    Future.delayed(const Duration(milliseconds: 300), () {
      context.push('/next');
    });
  }
}
`;
  const findings = analyzeFileChanges({
    filePath: 'lib/src/features/mall/presentation/widgets/sheet_helper.dart',
    fullText: patchCode,
    addedLines: makeAddedMap(patchCode),
  }).filter((f) => f.ruleId === 'FLR-PATCH-01' && f.severity === 'P1');
  assert.equal(findings.length, 1);
});

test('FLR-PATCH-02 [P1] catches token-logging catch blocks that silence errors with only Log.d/debugPrint', () => {
  const tokenCatch = `
class PayService {
  Future<void> sync() async {
    try {
      await api.sync();
    } catch (e) {
      debugPrint('failed');
    }
  }
}
`;
  const findings = analyzeFileChanges({
    filePath: 'lib/src/features/payment/pay_service.dart',
    fullText: tokenCatch,
    addedLines: makeAddedMap(tokenCatch),
  }).filter((f) => f.ruleId === 'FLR-PATCH-02' && f.severity === 'P1');
  assert.equal(findings.length, 1);
});

test('FLR-RIV-01 ignores synchronous nested callbacks after await (e.g. showGeneralDialog pageBuilder / ()=> callbacks)', () => {
  const code = `
class TicketSheetState extends ConsumerState<TicketSheet> {
  Future<void> open() async {
    final session = await createSession();
    final helper = Helper(
      currentAccountId: () => ref.read(userIdProvider),
      onClose: () {
        ref.read(closedProvider.notifier).state = true;
      },
    );
    await showGeneralDialog(
      context: context,
      pageBuilder: (dialogCtx, _, __) {
        return PopScope(
          onPopInvokedWithResult: (didPop, _) {
            Navigator.of(dialogCtx).pop();
          },
          child: const SizedBox(),
        );
      },
    );
  }
}
`;
  const findings = analyzeFileChanges({
    filePath: 'lib/src/features/live/presentation/widgets/sheet/ticket_sheet.dart',
    fullText: code,
    addedLines: makeAddedMap(code),
  }).filter((f) => f.ruleId === 'FLR-RIV-01');
  assert.equal(findings.length, 0);
});

test('FLR-PATCH-03 [P1] warns when stacking new epoch/flag/mounted patches inside >800-line giant state files', () => {
  const padding = Array.from({ length: 805 }, (_, i) => `// line ${i}`).join('\n');
  const addedChunk = [
    'int _extraEpoch = 0;',
    'bool _extraInFlight = false;',
    'void next() {',
    '  if (!mounted) return;',
    ...Array.from({ length: 14 }, (_, i) => `  final v${i} = ${i};`),
    '}',
  ].join('\n');
  const fullText = `${padding}\n${addedChunk}\n`;
  const addedLines = new Map();
  addedChunk.split('\n').forEach((line, idx) => addedLines.set(806 + idx, line));

  const findings = analyzeFileChanges({
    filePath: 'lib/src/shared/feed/presentation/giant_flow.dart',
    fullText,
    addedLines,
  }).filter((f) => f.ruleId === 'FLR-PATCH-03' && f.severity === 'P1');
  assert.equal(findings.length, 1);
});

test('FLR-API-LOOP & FLR-LEAK-01 allow Riverpod ref.listen / cascade ..listen callbacks', () => {
  const code = `
class DemoPage extends ConsumerWidget {
  @override
  Widget build(BuildContext context, WidgetRef ref) {
    ref
      ..onDispose(() {})
      ..listen(eventProvider, (_, next) {
        ref.invalidate(membersProvider);
      });
    return const SizedBox();
  }
}
`;
  const findings = analyzeFileChanges({
    filePath: 'lib/src/features/live/presentation/page/demo_page.dart',
    fullText: code,
    addedLines: makeAddedMap(code),
  });
  assert.equal(findings.filter((f) => f.ruleId === 'FLR-API-LOOP' || f.ruleId === 'FLR-LEAK-01').length, 0);
});

test('FLR-ASYNC-07 & FLR-PATCH-04 catch unsafe JSON numeric cast and empty setState(() {})', () => {
  const code = `
class OrderParser {
  int parseAmount(Map<String, dynamic> json) => json['amount'] as int;
}
class BadWidgetState extends State<StatefulWidget> {
  void refresh() {
    setState(() {});
  }
  @override
  Widget build(BuildContext context) => const SizedBox();
}
`;
  const ids = new Set(
    analyzeFileChanges({
      filePath: 'lib/src/features/mall/data/order_parser.dart',
      fullText: code,
      addedLines: makeAddedMap(code),
    }).map((f) => f.ruleId),
  );
  assert.ok(ids.has('FLR-ASYNC-07'));
  assert.ok(ids.has('FLR-PATCH-04'));
});
