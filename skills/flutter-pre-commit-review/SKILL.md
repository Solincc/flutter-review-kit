---
name: flutter-pre-commit-review
description: >-
  Run a high-signal pre-commit code review (P0/P1 only) for Flutter/Dart repositories before
  running git commit. Executes deterministic checks first, then audits only irreducible semantic
  risks in the current branch (since base branch + uncommitted) or an explicit scope. Use when
  the user asks to review changes before committing, run pre-commit review, check blocking issues,
  or says 提交前审查、做一下提交前审查、代码审查、审一下当前分支/改动/提交.
metadata:
  version: "3.0.0"
---

# Flutter Pre-Commit Review (P0 / P1 Only)

> **5 Disciplines**:
> 1. **Code over prose**: Never re-check rules `pre_commit_guard.mjs` already covers.
> 2. **Strict diff scope**: By default, audit all changes since the current branch's auto-detected base branch (committed-but-not-PR'd + uncommitted + untracked; falls back to uncommitted-only on base branches), or the explicit `--uncommitted` / `--staged` / `--base` / `<commit>` / `<path>` scope; read callers only to verify findings; ignore pre-existing debt.
> 3. **Fresh context**: Prefer running in a clean session (ideally a different model than the author).
> 4. **Verify first**: Confirm every suspected defect against full file contents before reporting.
> 5. **Root-cause over band-aid**: NEVER silence a finding with `if (x == null) return;`, `if (!mounted) return;`, `try/catch`, `?? default`, `Future.delayed`, or `Log.d`. Fix the upstream lifecycle, trigger timing, or state machine.

## Step 1: Run Deterministic Guard

```bash
node "$HOME/.agents/skills/flutter-pre-commit-review/scripts/pre_commit_guard.mjs" --json
```
Pass no extra flags by default to automatically audit everything since the current branch's base branch (e.g. `dev/2.0.0` / `origin/main`: all branch commits + uncommitted + untracked; falls back to uncommitted-only on base branches). Pass `--uncommitted` for working-tree only, `--staged` for staged-only, a `<commit-sha>` / `<path>` for a specific commit/PR/module, or `--base <ref>` to override the base branch. Include returned `findings` verbatim; stop immediately if `changedFileCount === 0`. Load `projectOverrides` first (if non-empty) instead of reading huge root docs, and load `relatedSpecs` only when `riskTier != L1`.

## Step 2: Semantic Audit (Only Irreducible Judgment Calls in `triggeredDomains`)

1. **`ASYNC`**: API fired before auth/prereqs are ready, from a hidden Tab, or re-triggered in a self-loop; `unawaited(...)` hiding async errors/races; missing epoch check on refresh/filter/load-more (including late `catch`/`finally`); optimistic rollback clobbering newer metadata; cross-account in-flight leaks.
2. **`RIV`**: `autoDispose` async write via `ref.read(notifier)` lacking `ref.keepAlive()`; non-idempotent provider hitting Riverpod 3.x 10x auto-retry; off-screen auto-pause breaking background sync; transient network error wiping loaded UI.
3. **`MEDIA`**: Exit/cleanup stopping a player, surface, or mini-window claimed by a newer lease; post-exit preload/audio-focus race; asymmetric release of PlatformView, camera, effects, WebRTC, or wakelock.
4. **`PAY_AUTH`**: Client faking payment success or balance before server verification; external payment returning with no SDK callback leaving lock stuck; token-refresh concurrency/logout loop or missing replay guard.
5. **`DATA`**: Missing/nullable business values (money/counts) coerced with `?? 0` / `?? ''`; `dynamic` escaping; DB schema modified without `schemaVersion` bump + migration.
6. **`UI`**: Unneutralized default ripple/underline/divider; cross-role token misuse; modal failing to isolate background screen-reader focus; fixed text height clipping scaled fonts.
7. **`PLATFORM` (Android / iOS / Web / Desktop)**:
   - Dual-platform parity: new permissions in `AndroidManifest.xml` matched with `Info.plist` usage descriptions and denied-permission settings loop; Android `PopScope`/back-key vs iOS swipe-back consistency; iOS `AudioSession`/PiP vs Android background/selector resume.
   - SafeArea / keyboard avoidance (`resizeToAvoidBottomInset`) on notched screens and gesture navigation bars; Web/Desktop graceful fallback for native-only plugins.
8. **`TEST`**:
   - **Anti-gaming**: Did the diff patch a symptom (`addPostFrameCallback`, `Future.delayed`, defensive `if`/`catch`) instead of fixing the root cause?
   - **Mutation check**: Would the added test fail if the fix condition were deleted? Do async fixes test out-of-order completion (`Completer`/`fake_async`)?
   - **Absence blindness**: What MUST have changed alongside this diff (error/empty state, caller, spec, migration) but is missing?

## Step 3: Output Format

- First line: `[P0: N | P1: M]` (Risk: `L1/L2/L3`) + brief verdict (`阻塞必须修复: N | 建议修复: M`).
- If `N == 0 && M == 0`: output `No P0/P1 findings — ready to git commit.` (strictly NO P2/style nitpicks).
- Otherwise split into two concise sections (omit empty section):
  - `### 🔴 阻塞必须修复（P0）` — must fix before `git commit`.
  - `### 🟡 建议修复（P1）` — high-risk defects recommended to fix/confirm before PR (never P2 nitpicks).
- Under each section, list per bug class: `[RuleID] file:line` + **Failure path** + **Root-cause minimal fix**. Label untouched debt `[Pre-existing]`.
