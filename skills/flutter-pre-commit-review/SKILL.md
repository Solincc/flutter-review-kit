---
name: flutter-pre-commit-review
description: Run a high-signal hybrid pre-commit & pre-PR code review for Flutter/Dart repositories. Combines Alibaba-style deterministic bundling & 100% file coverage, OpenAI Codex author-would-fix bug criteria, Anthropic independent verification (>=80% confidence), and CodeRabbit v2 caller/sibling-path investigation. Use when the user asks to review changes before committing or opening a PR, runs /flr or $flr, or says 提交前审查、做一下提交前审查、代码审查、审一下当前分支/改动/提交.
metadata:
  version: "4.0.0"
---

# Flutter Hybrid Pre-Commit & Pre-PR Review (v4)

> **Core Principles (Synthesized from OpenAI Codex, Anthropic Claude, Alibaba OpenCodeReview & CodeRabbit v2)**:
> 1. **Deterministic first, LLM second**: Never re-check mechanical rules `pre_commit_guard.mjs` already covers.
> 2. **100% file coverage**: Every file in `reviewBundles` must end as `reviewed` or `skipped` (with reason). Never silently skim a large PR or stop after the first bug.
> 3. **Adversarial investigation outside the diff**: Do not just read `+` lines passively. Trace callers, sibling paths, lifecycle ancestors, and cache readers/writers to prove concrete failure scenarios.
> 4. **Verify before reporting (≥ 80% confidence)**: Re-verify every candidate finding against full file contents and the whole PR diff. Drop unverified speculation and pure style nitpicks—but **never** suppress a concrete, reproducible behavioral bug.
> 5. **Root-cause over band-aid**: Never recommend masking bugs with `if (!mounted) return`, empty `try/catch`, `?? 0`, or `Future.delayed`; fix the upstream lifecycle, state machine, or contract.

## Stage 1: Deterministic Guard & Smart File Bundling

```bash
node "$HOME/.agents/skills/flutter-pre-commit-review/scripts/pre_commit_guard.mjs" --json
```

- Default (no flags): automatically detects the current branch's base branch (e.g. `dev/2.0.0` / `origin/main`) and audits all branch commits + uncommitted + untracked changes (falls back to uncommitted-only when on a base branch).
- Pass `--uncommitted`, `--staged`, `--base <ref>`, `<commit-sha>`, or `<path>` when explicitly requested.
- Stop immediately if `changedFileCount === 0`.
- Include all returned deterministic `findings` (`FLR-*`) verbatim.
- Load `projectOverrides` (`extra_rules.md`) first if non-empty; load `relatedSpecs` when `riskTier != L1`.

## Stage 2: Bundle-by-Bundle Adversarial Investigation & Review

Build a checklist from every entry in `reviewBundles` (already grouped by feature/module/layer). For each bundle:
1. Inspect the diff (`git --no-pager diff` / full file for untracked files) and enough surrounding code to understand intent.
2. Read `$HOME/.agents/skills/flutter-pre-commit-review/references/adversarial_probes.md` for the domains present in `triggeredDomains` and **actively try to break** the implementation with concrete hostile sequences (sibling-path parity, write/payment timeouts & idempotency, malformed paste inputs, `PopScope`/exit-animation races, widget tree swaps unmounting native views, A→B→A cancel races, account-switch/session cache leaks, audio focus/surface handoff, `resumed` bypassing dialogs, 320px + 200% font scale).
3. Trace affected callers and deleted/changed interfaces outside the diff to verify before/after behavior.
4. Mark every file in the bundle `reviewed` (or `skipped` with reason). Do NOT stop at the first defect.

## Stage 3: Independent Verification & Reconciliation Gate

Before outputting ANY candidate finding, cross-examine it against the full codebase and whole diff:
- **Reproducible trigger**: Can you state the exact user sequence, input, timing, or environment that triggers it?
- **Whole-PR reconciliation**: Is it already prevented elsewhere in the PR, or intentional per spec/caller?
- **Introduced by this change**: Ignore untouched pre-existing debt (unless worsened by this change, or label `[Pre-existing]`).
- **Confidence ≥ 80%**: Drop speculative "might happen" claims and trivial linter/style nitpicks.

## Stage 4: Output Format

- **First line**: `[P0: N | P1: M] | Risk: L1/L2/L3 | 覆盖率: X/Y 文件` (list any skipped files + reasons if `X < Y`).
- **If `N == 0 && M == 0`** (after auditing 100% of `reviewBundles`): output `✅ 无阻塞与建议修复项 — ready to git commit.`
- **Otherwise split into two concise sections** (omit empty section; strictly NO P2 style/naming nitpicks):
  - `### 🔴 阻塞必须修复（P0）` — Crash, data/money loss, security leak, merge conflict, broken build, or universal broken flow.
  - `### 🟡 建议修复（P1 — 明确行为缺陷与高危隐患）` — Any concrete, reproducible defect the author would fix if shown (race conditions, duplicate submit/timeout retry, input tampering, `PopScope`/route races, player/controller unmounts, audio/resource leaks, sibling-path misses, cross-account/cache leaks, extreme-scale layout clipping).
- Under each section, group by defect class with: `[RuleID/Domain] file:line` + **触发场景（Scenario/Input）** + **故障路径（Impact）** + **根因最小修法（Fix）**.
