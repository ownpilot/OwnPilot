# OwnPilot loading and OAuth panel review — 23 October 2026

## Round 12 — initial routing load ownership

### Summary

Continuing the [previous routing round](QUALITY_REVIEW_2026-10-23_ROUTING.md),
this review covered initial loading, OAuth device flow and the OAuth config
editor. Three defect groups, F031–F033, were reproduced and fixed. No dependency,
database schema or gateway endpoint was added.

The initial Git status/hashes for 722 dirty/untracked files and original sources
are retained under `.temp_files/review_20261023_round12/`. RED used a read-only
Vite load overlay; old source was not restored in the shared checkout.

### Toolchain

Root/UI manifests and Vitest/Playwright configuration: pnpm 12.15.0,
TypeScript 7 native + TS6 compiler API, React 19.3.1, Vite 8.3.5, Vitest 5.0.5,
Playwright 1.64.1, ESLint 10 and Prettier 3.9.10. The registry Vitest version was
checked. Existing happy-dom/createRoot and V8 coverage were used. No JS race
detector is configured; deferred barriers and a fake clock force completion
order. Browser clock APIs were checked against installed Playwright types.

### Findings

#### F031 — race — Medium — an old routing load could overwrite a newer draft

- Location: `ModelRoutingPage.tsx`, `loadData` and mount cleanup.
- Root cause: success, error and finally handlers of the first StrictMode-retired
  request could change the second load's state. Process, channel-text and media
  drafts were reset from an old snapshot.
- Proof (before): `.temp_files/prove_F031_routing_load.mjs`; preserved source
  produced **1 passed / 5 failed**. A complete current load is the positive control.
- Patch: request generation; await/catch/finally write only for the current
  generation. Cleanup invalidates pending loads.
- Proof (after): `.temp_files/verify_F031_routing_load.mjs` → **6 passed**,
  three consecutive `FIX VERIFIED` runs; original proof → `PROBLEM NOT REPRODUCED`.
- Regression test: `packages/ui/src/pages/ModelRoutingPage.test.tsx`.

## Round 13 — OAuth attempts and config editor

### Findings

#### F032 — race / resource ownership — Medium — a cancelled sign-in attempt could continue

- Location: `auth/ProviderAuthPanel.tsx`, start/poll/timer/cleanup and providerAuth helpers.
- Root cause: Cancel cleared only the existing timer. A pending poll could create
  another timer, an old result could end a newer provider flow, and a late start
  response could open a verification tab after unmount. Polling also occurred at
  the exact client deadline.
- Proof (before): `.temp_files/prove_F032_oauth_flow.mjs` → **8 passed /
  8 failed**, including the real API-client transport contract. Normal success,
  Cancel before timer startup, terminal errors, retry and unsafe-URL controls passed.
- Patch: active-attempt identity and AbortController; each async continuation
  checks ownership. Cancel/unmount invalidates the attempt, clears timers and
  forwards abort. Client expiry uses `>=`. Start/poll helpers accept backward
  compatible optional RequestOptions, preserving default POST paths/bodies/call shapes.
- Proof (after): `.temp_files/verify_F032_oauth_flow.mjs` → **16 passed**,
  three consecutive `FIX VERIFIED` runs; original proof → `PROBLEM NOT REPRODUCED`.
- Regression tests: `auth/ProviderAuthPanel.test.tsx` and
  `api/endpoints/providerAuth-flow-contract.test.ts`.

#### F033 — race / data ownership — Medium — OAuth config and refresh could change a newer draft

- Location: the panel's config load/save/clear and provider-entry loads.
- Root cause: a late config response overwrote input; a reopened editor for the
  same provider accepted an old response. Save/Clear could start before config
  was read. Old Clear closed another form, post-submit edits disappeared, and
  list refresh hid the active form/code.
- Proof (before): `.temp_files/prove_F033_oauth_config.mjs` → **4 passed /
  11 failed**. Current Save/Clear and their failure/retry controls passed.
- Patch: config session/revision and provider-local pending writes. Responses
  update only their own session; loaded fields merge with typed fields and newer
  drafts survive. Writes are blocked until a successful read, with visible Retry
  on failure. Background entry refresh retains loaded UI and rejects old results.
  Cancel allows work on another provider; duplicate writes for the pending
  provider cannot start.
- Proof (after): `.temp_files/verify_F033_oauth_config.mjs` → **15 passed**,
  three consecutive `FIX VERIFIED` runs; original proof → `PROBLEM NOT REPRODUCED`.
- Regression test: `packages/ui/src/pages/auth/ProviderAuthPanel.test.tsx`.

### Not reproduced (dropped)

The candidate that toast actions restarted effects on every notification was
not reproduced: ToastProvider supplies a memoized, lifetime-stable action value.
No patch was made for that candidate. No other unproven candidate was presented
as a product defect.

### Validation

| Check                                                           | Result                                                                                   |
| --------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| New permanent Vitest cases                                      | 37 cases; three verifiers passed three consecutive runs each                             |
| Focused routing/auth/wire + existing API page/endpoint controls | 5 files, 270 passed                                                                      |
| Full uncached matrix                                            | **32,136 passed, 4 inherited skips, 0 failed**; four packages                            |
| UI package                                                      | 165 files; 2,536 passed / 1 inherited skip                                               |
| UI V8 coverage                                                  | 58.48% statements / 53.28% branches / 50.37% functions / **59.91% lines**                |
| Build / typecheck / lint                                        | 4 / 6 / 6 successful tasks; all uncached                                                 |
| Frozen install / scoped format / git diff --check               | Passed                                                                                   |
| Dependency audit / outdated                                     | 0 advisories at every severity; outdated result {}                                       |
| Final Linux image                                               | Node v26.12.1, PostgreSQL 18.6; build passed                                             |
| Production auth/API/DB/mobile checks                            | 13/13 passed; no exceptions                                                              |
| Prior provider-config persistence control                       | 8/8 passed; original fixture settings restored                                           |
| Old image, real browser                                         | 10 prior controls passed / 6 new OAuth cases failed at the intended ownership assertions |
| Final image, real browser                                       | **16/16 passed**, 1440px / 375px; no retries/skips/flaky results                         |
| Required panel-smoke discovery                                  | Auth setup + 16 panel tests in 5 files; new cases are in the correct project             |

### Boundaries

- No real OAuth account, provider token or paid model call was used. Browser
  provider-auth I/O and popups are controlled fixtures; panel, navigation and
  application sign-in run against the real gateway.
- Client Cancel/abort does not revoke authorization already committed by the
  gateway/provider. This UI fix does not claim credential revocation or server
  device-flow transaction cancellation.
- UI coverage does not cover every screen behavior. Coverage was run for UI;
  all tests ran in the four-package full matrix.
- Hosted CI, deployment, migration of existing data to PG18 and a long soak were not run.
- No skips, timeout increases, automatic retries or reduced coverage thresholds were added.
- DFMT was unavailable; bounded native fallback was announced.

### Working tree

Starting revision: `eb4c27f29d4d12778621a83e49cd673cd8b62239`. Of the initial dirty
files, **719 remained byte-identical; 3 were deliberately edited.** No unexpected
baseline change was found. Prior routing regressions and other Playwright settings
were preserved by hash. `preservation.json` records the final comparison;
`task-only-routing.diff`, `task-only-auth.diff` and `task-only-api.diff` isolate
this round's changes. No commit, push, user-data migration or volume deletion
was performed. The review app and separate PG18 fixture were stopped; the
existing PG16 service was untouched and all volumes were retained.

### Next scope

Gateway device-flow/sign-out and parallel credential updates are next. Use a
controlled OAuth server to verify cancellation/restart order. Next finding ID: F034.

Evidence directory: `.temp_files/review_20261023_round12/`. `final-receipt.json`
and `source-fingerprints.json` associate commands with source; every main command
used the same source fingerprint.

[375px OAuth config evidence](../.temp_files/review_20261023_round12/oauth-config-375.png) ·
[1440px OAuth config evidence](../.temp_files/review_20261023_round12/oauth-config-1440.png)
