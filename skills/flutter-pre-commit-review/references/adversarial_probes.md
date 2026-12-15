# Stage 2A: Technical Adversarial Probes (On-Demand Playbook)

Use these concrete failure-scenario probes during **Stage 2A** for each `reviewBundle` matching `triggeredDomains`. Actively try to break each state machine with concrete event sequences, malformed inputs, and sibling-path checks. Report each root cause once (cite the primary rule ID and attach secondary timing evidence if relevant).

## 1. Sibling-Path Parity & Caller Impact (ALL Domains)
- **Sibling-path parity**: Compare all entrypoints sharing the same business contract (retry button, pull-to-refresh, tab reselect, foreground resume, return-from-subpage). If one path relies on an upstream unified guard and another checks locally, prove the effective protection actually differs before reporting.
- **Deleted/changed public contracts**: For every deleted file (`deletedFiles`) or changed/removed public method, field, or enum, grep all remaining callers to verify before/after behavior.

## 2. Payments, Money & Write Idempotency (`PAY_AUTH`, `DATA`)
- **Timeout, duplicate & idempotency window**: Deduplicate by business operation ID + server state. Probe: (a) same order timeout + retry, (b) two distinct orders of the same amount, (c) replay after idempotency key retention expires (e.g. Stripe v1 keys may be pruned after 24h, creating a new charge if reused). For long-pending orders, query server status first—never blindly rotate keys or resend.
- **Pending-order survival & confirmation**: Persist pending order ID across page exit / app restart. Native SDK unknown/timeout/missing-callback states (e.g. focus loss, SDK `8000`/`6004`) must query server status, not reset to "cancelled". Confirm by **both** order ID and exact amount/currency minor unit.
- **Amount & input boundaries**: Test pasting `1,000.00`, decimal comma `100,50`, embedded space `100 50`, multi-line `100\n50` (`maxLines: 1` strips newlines before `TextInputFormatter`), 64-bit `int` overflow on minor-unit multiplication, and `limit == 0` per actual contract. Lock confirmed amount, channel, and user session from pre-order through final submit.

## 3. Route Lifecycle, `PopScope` & Deep Links (`ASYNC`, `UI`)
- **Verify the actual route being popped**: `mounted` does NOT prove the page is top-of-stack (`isCurrent`), and `Navigator.maybePop()` returning `true` does NOT prove the pop succeeded. Verify `didPop`, custom back buttons / shared `PageShell` default `onBack` (check source for direct `Navigator.pop()`), and whether an in-flight callback mid-pop can pop the **parent** page or launch a native SDK on a leaving route.
- **Subpage pushed on top (`isCurrent` vs `isActive`)**: Opening a help/agreement page mid-request must neither pop the wrong route nor silently drop completion and leave the page stuck.
- **Nested `RouteObserver` & `NAV-03` deep-link/push entry**: Verify nested navigators observe the right `RouteObserver`. For deep links/push notifications (`NAV-03`), verify parameter parsing, auth/entitlement gating, and fallback when target state or route stack is absent on cold start.

## 4. Async Races, State, Cache & Riverpod (`ASYNC`, `RIV`, `DATA`)
- **`ASYNC-06` (`forEach(async ...)`)**: `Iterable.forEach` ignores returned `Future`s—caller returns before work finishes and errors escape. Use `for-in` + `await` or `Future.wait`.
- **`ASYNC-07` (Stale response / error / `finally` pollution)**: Applies **both** with and without `.timeout(...)`. Probe: (a) A completes after B → overwrites result; (b) A fails after B succeeds → overwrites with old error; (c) A's `finally` clears `isLoading` while B is still pending; (d) `A₁ → B → A₂` same-key re-entry where comparing query key alone cannot distinguish `A₁` from `A₂`—must guard every exit with a monotonic epoch/token.
- **`STATE-01` (Optimistic rollback clobber)**: Rapid `1 → 2 → 3` where update 2 succeeds first, then update 1 fails and rolls back to `1`, clobbering confirmed `3`. Verify version/epoch check before rollback or serialize per entity.
- **`STATE-02` (In-place mutation missing notify)**: Mutating a `List`/`Map`/`Set` inside `ValueNotifier` or immutable state without replacing the reference emits 0 notifications.
- **`STATE-03` (`didUpdateWidget` stale subscription)**: Switching a widget's controller/stream/listenable prop without detaching the old listener and attaching the new one leaks or listens to the old source.
- **`STATE-04` (Riverpod 3.x semantics — when repo uses Riverpod 3.x)**: Check automatic retry causing duplicate non-idempotent side effects in build paths (note `Error`/`ProviderException` are excluded by default), offscreen listener pause dropping required updates, and default `==` filtering (`updateShouldNotify`) suppressing needed notifications.
- **`AUTH-01` (Session/account-switch writeback)**: Even for **same-user logout → re-login** (not just switching to a different `userId`), stale in-flight callbacks from the previous session must not write into the new session's state/cache/repo. Key by `userId` + session epoch and clear drafts/caches on logout.
- **Cache, null eviction & pagination**: Distinguish full update, partial patch, omitted field, and explicit `null` clearing. Empty page with advancing cursor may continue boundedly per contract—flag only when cursor stalls, loops, or lacks termination. Check per-row N+1 fan-out across initial load, scroll, and global mutation broadcasts.

## 5. Security, Storage, Dependencies, Perf & Quality (`PAY_AUTH`, `DATA`, `TEST`)
- **`SEC-05` (Log/diagnostic leak)**: Tokens, cookies, passwords, PII, or full auth headers written to logs, crash breadcrumbs, or error reports.
- **`SEC-06` (TLS & WebView native bridges)**: Unconditional `badCertificateCallback => true` in release paths, or untrusted origins/iframes/redirects able to invoke privileged JS/native bridges.
- **`SEC-07` (Client-bundled secrets)**: Server-only secrets embedded via source, assets, generated config, or `--dart-define` (obfuscation does NOT protect client secrets; distinguish public client IDs from privileged credentials).
- **`DATA-01` (Storage & schema migration)**: Adding/changing Drift/SQLite/Hive/SharedPreferences schema or serialization without migration, fallback, or forward/backward compatibility for upgrading users.
- **`DEP-01` (Dependencies)**: Check `pubspec.yaml`/`pubspec.lock` for unexpected Git/path sources, `dependency_overrides`, major upgrades breaking callers, or unjustified `ignored_advisories`.
- **`PERF-01` (Measurable perf regression)**: Only flag concrete algorithmic/rendering regressions (e.g. eagerly instantiating all list rows, O(N²) work in hot scroll/build paths, uncached huge image decode) with trigger frequency & data scale—otherwise propose profiling in profile mode + DevTools.
- **`L10N-01` & `BUILD-01`**: ARB placeholder/plural/unit changes altering business meaning across locales; target flavor missing required assets/entrypoints in release builds.
- **`TEST-01` (Tautological tests)**: New/modified tests whose assertions pass even when the claimed behavior is broken (early return, wrong branch, fake returning expected value directly). Report as test-effectiveness issue, not product crash.

## 6. Media, Surface Pools & OS Audio Focus (`MEDIA`, `PLATFORM`)
- **Handoff & lease ownership**: Exiting without a handoff receiver must release playback + audio lease; paywall/entitlement rejection must stop handed-off preview streams. Re-verify lease ownership after `await mute/stop` so an old callback never disposes a newer holder's player; bound `stop()` with a timeout.
- **Android / iOS Audio Focus**: Distinguish Android `AUDIOFOCUS_LOSS_TRANSIENT`, `LOSS_TRANSIENT_CAN_DUCK`, and permanent `AUDIOFOCUS_LOSS`, plus iOS `AVAudioSession.InterruptionOptions.shouldResume`. Never auto-resume if the user paused, left the page, or lost entitlement during interruption.
- **Optional Live / IM 5-Scenario Check** (enable ONLY when Live/IM code is touched):
  1. *Reconnect gap*: seq 10 → disconnect → receive 12 → backfill 11, 12 (fill gap without duplicating 12).
  2. *Send timeout retry*: server accepted, ACK lost, client resends, late ACK arrives (dedup by client/server msg ID; never merge two distinct identical user messages).
  3. *Room switch `A₁ → B → A₂`*: late message/gift/leave callback from `A₁` must not pollute `A₂` or release `A₂`'s player.
  4. *Danmaku burst*: queue bounded, drop/merge only contract-allowed low-priority items, preserve/compensate guaranteed events (gifts/system).
  5. *Background + kicked offline*: invalidated session must not auto-reconnect; release owned resources without killing legitimately shared ones.

## 7. Widget Tree, Extreme Layout & Platform Releases (`UI`, `PLATFORM`)
- **Widget stability & lifecycle**: Conditional branches swapping ancestor widget types (`Consumer` ↔ `ValueListenableBuilder`, unmounting refresh/player wrappers) dispose native views and lose state. Check `AppLifecycleState.resumed` not restarting timers/navigation behind open confirmation dialogs.
- **Layout & accessibility**: Verify `320×568` narrow screens + `200%` text scale + RTL + long strings keep primary actions reachable without clipping; custom controls expose `Semantics` labels/states/actions (prefer `meetsGuideline` a11y tests).
- **Platform Release Gates** (check when touching native/platform/build configs; treat future deadlines as planned risk unless release-blocking):
  - **Xcode 27 / iOS 27 SDK**: UIKit apps require `UIScene` migration (check custom `AppDelegate`, cold start, deep link, push, and login callbacks firing exactly once).
  - **Google Play targetSdk**: New/updated apps require API ≥ 36 (Wear/Auto ≥ 35, TV/XR ≥ 34); check final release `targetSdk`, not `compileSdk`.
  - **16 KB memory pages (API ≥ 35, 64-bit, enforced 2027-02-01)**: Verify AAB/APK native `.so` ELF alignment including transitive SDKs (Flutter engine, player, IM).
  - **Android 17 (API ≥ 37)**: Large screens (`≥ 600dp`) drop API 36's orientation/resizability opt-out; direct LAN access requires `ACCESS_LOCAL_NETWORK` runtime permission & revocation handling.
