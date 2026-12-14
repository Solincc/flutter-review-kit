# Adversarial Review Probes (On-Demand Playbook)

Use these concrete failure-scenario probes during **Stage 2 (Investigate & Review)** for each `reviewBundle` matching the domain. Do NOT skim passively—actively try to break each state machine with concrete event sequences, malformed inputs, and sibling-path checks.

## 1. Sibling-Path Parity & Caller Impact (ALL Domains)
- **Check every sibling path**: Whenever a fix/guard is added to one entrypoint (e.g. empty-state retry button, one feed tab, one submit callback, pull-to-refresh vs pagination), search the codebase for **all sibling entrypoints** (foreground resume, tab switch/reselect, other channels, return-from-subpage callbacks). Did any sibling path miss the same guard or reuse the wrong callback?
- **Before/after caller contract**: For every changed or deleted public method/field/enum, grep callers to verify no consumer breaks or silently changes behavior.

## 2. Payments, Money & Write Idempotency (`PAY_AUTH`, `DATA`)
- **Timeout after server acceptance**: If a submit/withdraw/pay API times out or errors after the server may have accepted it, does the UI blindly show "Failed, please retry" without re-checking order/pending state (risking duplicate withdrawal/charge)?
- **Pending-order survival across page exit & app restart**: If polling ends while an order is still pending/unknown, is the pending order ID persisted across page exit and app restart so re-entering cannot create a duplicate order for the same amount?
- **Native SDK unknown / missing-callback states**: Does focus loss or missing native callback fall back to "user cancelled" (allowing duplicate orders), instead of treating unknown/timeout/SDK `8000`/`6004` codes as "query server status"? Does order confirmation verify BOTH **order ID** and **exact amount** (preventing a prior order's credit from falsely confirming the new order)?
- **Amount & input formatting boundaries**:
  - What happens when pasting `1,000.00`, decimal comma `100,50`, embedded space `100 50`, or multi-line `100\n50` (note: Flutter `maxLines: 1` strips newlines *before* custom `TextInputFormatter` runs!)?
  - Can huge integers overflow 64-bit `int` when multiplied by `100` (yuan → cents)?
  - Do displayed min/max limits match validation limits (including `limit == 0` never falling back to full balance)?
  - Are confirmed amount, channel choice, and active user session locked from pre-order through confirmation dialogs to final submit?

## 3. Route Lifecycle, `PopScope` & Nested Navigators (`ASYNC`, `UI`)
- **Top-bar bypass of `PopScope`**: Does a custom back button—**or a shared `PageShell` / custom `AppBar` wrapper's default `onBack` handler (open the shell widget source to verify!)**—call `Navigator.pop()` directly instead of `Navigator.maybePop()`, bypassing `PopScope(canPop: false)`?
- **Exit-animation window (`mounted == true`)**: During a pop transition, `mounted` stays `true` until animation ends! Can an in-flight pre-order/submit callback arrive mid-pop and either launch a native SDK on a leaving page OR call `Navigator.pop()` and accidentally pop the **parent** page?
- **Subpage pushed on top (`isCurrent` vs `isActive`)**: If the user opens an agreement/help page while a request is in flight (`isCurrent == false`, `isActive == true`), does `Navigator.pop` close the wrong route, or does checking `!isCurrent` silently drop the callback and leave the page stuck?
- **Nested Navigator `RouteObserver` mismatch**: Is a child-tab widget subscribing to a root `RouteObserver` (or vice versa) so root-navigator pushes (e.g. search/detail) never fire `didPushNext` to pause video or timers?

## 4. State Reversals, Cache Keys & Event Fan-Out (`ASYNC`, `RIV`, `DATA`)
- **A → B → A cancel race**: Switching source/category `A → B` then tapping back to `A` before `B` completes—does an "already on A" early return leave `B` in flight so `B` overwrites `A` later, or fail to start initial playback/preview after recovery?
- **Session & account-switch leakage**: Are drafts, reply targets, eligibility caches, and gated/permissioned data sources keyed by `userId` (and session/room-round ID) and cleared on logout/account switch? On failure after account switch, can retry fall back to the previous account's gated repository?
- **Stale cache & null-field eviction**:
  - When a refresh returns a nullable field as `null` (e.g. unbound product card), does the cache delete the old entry instead of keeping stale data?
  - Does `AsyncValue.value` expose stale data during error/account-switch loading states?
  - Can a cancelled/older request still write to a shared cache key?
  - If the user continues editing or switches items while a submit is in flight, does the success callback blindly clear the current input?
- **Pagination & visibility invariants**:
  - Does `items == [] && hasMore == true` halt/error instead of advancing cursor into an infinite empty loop?
  - If user hides/dismisses the last visible item while the backing queue stays `ready`, does empty-state retry actually refetch?
  - Are exposure/analytics events fired only when items are actually visible (never on late responses after tab switch)?
- **Global-listener N+1 fan-out**: Does every item row in a list listen to a global mutation event (e.g. follow/like) so mutating 1 item triggers N remote refetches?

## 5. Media, Surface Pools & OS Audio Focus (`MEDIA`, `PLATFORM`)
- **No-receiver handoff leak**: When exiting a media page with no handoff receiver (e.g. entered from search), are both native playback (`stopPlay`) and fullscreen audio leases released?
- **Gate rejection revoking handoff**: When an entitlement/paywall gate rejects playback, is any handed-off background/preview stream also stopped?
- **Lease re-check after `await` & stop timeouts**: Before evicting/disposing a pooled native player after `await mute/stop`, re-verify the lease wasn't reclaimed by a newer page. Ensure `stop()` has a timeout so a hung native callback never deadlocks the pool slot.
- **OS Audio Focus (Android / iOS)**:
  - Transient loss (`AUDIOFOCUS_LOSS_TRANSIENT`): must mute & keep waiting for `AUDIOFOCUS_GAIN`—do NOT call `abandonAudioFocus()`, and do NOT wipe the transient interruption flag prematurely.
  - Permanent loss (`AUDIOFOCUS_LOSS`): system will NOT send `AUDIOFOCUS_GAIN`—explicit user playback/room switch must re-request focus across ALL media entrypoints (VOD + Live).
  - Priority preemption: ensure higher-priority playback immediately mutes lower-priority mini-players regardless of cross-instance transaction numbering.

## 6. Widget Tree Stability, Gestures & Extreme Layout (`UI`, `PLATFORM`)
- **Unstable wrapper type unmounting state/native views**: Does a conditional branch swap ancestor widget types (e.g. `Consumer` ↔ `ValueListenableBuilder`, or unmounting `PullToRefresh` on empty↔non-empty transition, or unmounting caption on sheet open) causing Flutter to dispose native players, break shared refresh controllers, or lose expand state?
- **Viewport narrowing & gesture competition**: Does `FittedBox` or fixed aspect scaling shrink normal content when bottom bars reduce height? Do horizontal sliders/progress bars compete with outer horizontal swipe-to-navigate detectors?
- **Lifecycle resume bypassing modal locks**: When a confirmation/disclaimer dialog is open, does backgrounding & resuming the app (`AppLifecycleState.resumed`) restart timers/auto-navigation behind the dialog?
- **Platform OS versions & extreme accessibility**:
  - Android 16 (API 36) large screens (`>= 600dp`) ignore orientation locks and keep edge-to-edge system bars under `immersiveSticky`—keep UI state synced with actual window orientation.
  - Check narrow viewports (`320×568`) + `200%` text scale + long English strings: fixed button heights or `maxLines: 2` clipping primary labels or mandatory links.
  - Custom checkboxes/sliders must expose `Semantics` labels, checked/value states, and adjustment actions.
