---
name: flutter-pre-commit-review
description: >-
  Run a high-signal pre-commit code review (P0/P1 only) for Flutter/Dart repositories before
  running git commit. Executes deterministic checks first, then audits only irreducible semantic
  risks in uncommitted changes (staged + unstaged + untracked) or an explicit base range. Use
  when the user asks to review code before committing, run pre-commit review, or check changes
  for blocking/critical issues.
metadata:
  version: "2.0.0"
---

# Flutter Pre-Commit Review (P0 / P1 Only)

> **Discipline** (synthesizing Anthropic, OpenAI Codex, Google Gemini, and @poteto):
> 1. **Code over prose**: Every mechanically checkable defect is enforced by `pre_commit_guard.mjs` — NEVER waste tokens re-checking rules the script already covers.
> 2. **Strict diff scope**: Audit ONLY uncommitted changes (or the requested `--base` range). Read full surrounding files and callers ONLY to confirm a finding. Never block on pre-existing debt.
> 3. **Fresh context / cross-model**: Prefer running in a clean session (ideally a different model than the one that wrote the code).
> 4. **Verify before reporting**: Confirm every suspected defect against actual file contents before reporting. Zero guessing from variable names.
> 5. **Root-cause over band-aid**: NEVER silence a finding by wrapping it in `if (x == null) return;`, `if (!mounted) return;`, `try/catch`, `?? default`, `Future.delayed`, or `Log.d` just to make the guard green. Fix the upstream lifecycle, trigger timing, or state machine instead.

## Step 1: Run Deterministic Pre-Commit Guard First

Run in the target repository root:

```bash
node "$HOME/.agents/skills/flutter-pre-commit-review/scripts/pre_commit_guard.mjs" --json
```

Pass `--staged` if the user wants staged-only review, or `--base <ref>` for a branch/PR sweep.

Inspect the JSON output:
- `findings`: Deterministic `[P0]` / `[P1]` defects already caught by code (include them verbatim at the top of your report; do NOT duplicate them).
- `riskTier` (`L1` / `L2` / `L3`), `triggeredDomains`, `localDocs`, and `relatedSpecs`: Load ONLY the directly relevant local contract files (`AGENTS.md`, `REVIEW.md`, matching `openspec/specs/*/spec.md`) when `riskTier != L1`.
- If `changedFileCount === 0`: stop immediately and tell the user there are no changes to review.

## Step 2: Semantic Audit (Only Irreducible Judgment Calls)

Inspect the exact diff (`git diff HEAD` + any untracked source files, or `git diff --cached` for `--staged`). Check **ONLY** the domains present in `triggeredDomains`:

1. **`ASYNC` (Timing, Out-of-order & Concurrency)**:
   - API called before auth/session/prerequisites are ready, from an inactive/hidden Tab, or re-triggered in a loop by state changes it writes itself.
   - First-screen / refresh / filter / pagination requests missing an epoch/version check before committing state (including late `catch`/`finally` overwriting newer state or cursors).
   - Refresh and load-more running concurrently without mutual exclusion, or transient pagination failure setting `hasMore = false`.
   - Optimistic write rollback restoring an entire stale snapshot and clobbering newer metadata fetched in the meantime.
   - `unawaited(...)` firing async mutations/requests without error handling or completion tracking, hiding failures or race conditions.
   - Missing re-entrancy / double-tap lock before async validation, submission, or route push; cross-account in-flight response leaking after logout/account switch.
2. **`RIV` (Riverpod 3.x Runtime Traps)**:
   - `autoDispose` provider triggered via `ref.read(notifier)` for an async write/upload/submit without `ref.keepAlive()` (or active subscription), risking mid-flight disposal and lost response.
   - Non-idempotent or business-error provider accidentally hitting Riverpod 3.x default automatic retry (up to 10x).
   - Off-screen provider auto-pause breaking background state updates, or assuming `ref.refresh` always allocates a brand-new Notifier instance.
   - Transient network errors wiping existing loaded UI into blank/error state or forcing logout instead of preserving data.
3. **`MEDIA` (Player / Surface / Native Resource Ownership)**:
   - Exit/cleanup callback stopping a player, surface, or PiP/mini-window already claimed by a newer route/lease generation.
   - Preload/preview/audio-focus callback firing after page exit; PlatformView, camera, effects, WebRTC, or wakelock not released symmetrically.
4. **`PAY_AUTH` (Money, Auth & Security Invariants)**:
   - Client faking payment success or locally computing/incrementing balance before authoritative server verification/snapshot.
   - External payment app / multi-instance selector returning to foreground with no SDK callback leaving an in-flight lock stuck forever.
   - Token-refresh 401 concurrency lock missing, refresh failure triggering logout loops, or replayed request lacking a skip-refresh guard.
5. **`DATA` (Over-defensiveness, Contract & Schema)**:
   - Missing/nullable business values (e.g., money, commission, counts) silently coerced with `?? 0` or `?? ''` instead of preserving `null` / empty display semantics; `dynamic` escaping or redundant null-checks/broad `try/catch` hiding real bugs.
   - Local DB schema modified without bumping `schemaVersion` + migration; cache keys missing account isolation.
6. **`UI` (Interaction & Accessibility)**:
   - Unneutralized platform default ripple/underline/divider violating the repo's design system; cross-role design token misuse (e.g., spacing token used as radius/fontSize).
   - Modal/drawer failing to isolate underlying screen-reader semantics (`ExcludeSemantics` / barrier) or fixed text heights clipping scaled system fonts.
7. **`TEST` (Root-Cause Fix, Anti-Test-Theater & Absence Blindness)**:
   - Anti-gaming / band-aid check: did the author (or AI) merely silence a linter/guard alert by adding defensive `if (!mounted)`, `try/catch`, `?? ''`, `Log.d`, or `Future.delayed` instead of fixing why the illegal state or timing race happens in the first place?
   - Mutation check: if the core fix condition were deleted, would the added test actually fail? Do async race fixes test out-of-order completion (`Completer` / `fake_async`) rather than happy-path order only?
   - Absence blindness: what MUST have been updated alongside this diff (error/empty state, caller, spec, migration) but is missing?

## Step 3: Output Format (High-Signal, Zero Padding)

- Start with a single summary line: `[P0: N | P1: M]` (Risk: `L1/L2/L3`).
- **No Findings Rule**: If `N == 0` and `M == 0`, output:
  `No P0/P1 findings — ready to git commit.`
  Do NOT invent nitpicks to fill space.
- For each finding, output strictly:
  - `[P0|P1][RuleID] path/to/file.dart:line`
  - **Failure path**: exact trigger sequence or counterexample.
  - **Minimal fix**: smallest concrete change.
- Group repeated instances of the same bug class into **one class-level finding** listing all affected `file:line` locations.
- Label untouched legacy issues as `[Pre-existing]` (informational only, never counted in `P0`/`P1`).
- **Evolution rule**: If the same defect class recurs across 2+ commits, convert it into a deterministic check in `pre_commit_guard.mjs` or a unit test — never expand this prompt with more prose.
