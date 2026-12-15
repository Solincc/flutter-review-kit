# Stage 2B: Business Logic, Boundaries & Refactoring Baseline (On-Demand)

Load this file during **Stage 2B** whenever a change touches business rules, conditional logic, pricing/entitlements, state machines, forms/inputs, or refactoring. Verify against the feature spec/PR intent first—when requirements are ambiguous or conflict with existing code, list them under **需确认 / 规则冲突** rather than fabricating a defect.

## 1. Business Logic (`BUS-01`..`BUS-08`)

| ID | Check | What to Verify / Break |
| --- | --- | --- |
| **BUS-01** | Requirement & intent parity | Does the final behavior match the explicit user story/spec/PR description? Any missing branch, inverted behavior, or silently dropped flow? |
| **BUS-02** | Condition & priority order | Check `&&` vs `||`, negation (`!`), `<` vs `<=`, and `if / else if` precedence (e.g. unauthenticated vs expired vs ineligible vs full). |
| **BUS-03** | State-transition legality | Are invalid transitions rejected (e.g. paid → pending, cancelled → active, completed → refunded)? Does every terminal state block late retries? |
| **BUS-04** | Permissions, roles & tenancy | Are role/entitlement/ownership checks enforced on **every** entrypoint (UI, deep link, retry, background refresh), not just hiding a button? |
| **BUS-05** | Money, quantity & rounding | Use integer minor units (or exact decimal) where required—never `double * 100` truncation (`19.9 * 100 = 1989.9999999999998`); check tax/discount order, currency minor units, and `limit == 0` semantics. |
| **BUS-06** | Time windows & timezones | Check half-open `[start, end)` vs closed `[start, end]` boundaries, UTC vs local timezone conversion, DST, cross-day/cross-year edges, and clock skew. |
| **BUS-07** | Multi-step atomicity & rollback | In multi-step writes (local + remote, cache + DB, UI + server), what state remains if step 2 fails or times out? Can rollback clobber a newer confirmed write? |
| **BUS-08** | Side-effect idempotency | Are analytics, coupons, notifications, ledger writes, and retries deduplicated by stable business/operation ID so network retries never double-fire? |

## 2. Boundary Conditions (`EDGE-01`..`EDGE-06`)

| ID | Boundary | Concrete Edge Inputs to Probe |
| --- | --- | --- |
| **EDGE-01** | Empty / null / missing | `null`, `""`, whitespace-only, `[]`, `{}`, missing optional JSON field vs explicit `null` (clearing a previously cached field). |
| **EDGE-02** | Numeric extremes | `0`, `-1`, `1`, `min - 1`, `min`, `max`, `max + 1`, `double.nan`, `double.infinity`, 64-bit `int` overflow on multiplication. |
| **EDGE-03** | Strings & Unicode | Combining grapheme clusters / family emoji (`'👨‍👩‍👧'.length == 8` UTF-16 code units vs `runes.length == 5` vs 1 visual character), RTL text, IME composition, multi-line paste. |
| **EDGE-04** | Collections & pagination | 0 items, 1 item, exact page-size multiple, duplicate IDs across pages, cursor not advancing, deleting/hiding the last item on a page. |
| **EDGE-05** | Network & offline recovery | Timeout after server acceptance, offline → online reconnect storm, slow response arriving after retry succeeded, 401/403 token refresh race. |
| **EDGE-06** | Platform & lifecycle edges | App backgrounded mid-operation, OS process death/restore, rapid double-tap, back-press during transition animation, deep-link cold start. |

## 3. Behavior-Preserving Refactoring Baseline

When a PR claims to be a **pure refactor** (or mixes refactor + feature):
1. **Default values & parameter semantics**: Did any renamed/moved constructor, copyWith, or API wrapper silently change a default value, nullability, or error-swallowing behavior?
2. **Call order & lifecycle timing**: Did extracting a helper/widget move an initialization, subscription, or disposal earlier/later (e.g. into `build()`, or changing widget tree types so `State` unmounts)?
3. **Deleted/renamed symbols**: For every file in `deletedFiles` or removed public symbol, grep all callers (including tests, routes, DI bindings, and platform channels) to confirm zero broken or silently bypassed paths.
