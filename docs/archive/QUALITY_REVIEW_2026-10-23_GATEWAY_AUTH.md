# OwnPilot gateway OAuth and test contract review — 23 October 2026

## Setup evidence

Scope: `packages/gateway/src/services/auth/oauth-flow.ts` and colocated tests.
`routes/auth.ts`, `core/agent/auth/oauth-device.ts` and existing tests were read
as contract controls. Product changes are limited to gateway orchestration.
Root AGENTS.md was read; no nearer instructions were found. Starting revision:
`eb4c27f29d4d12778621a83e49cd673cd8b62239`. Initial status/hashes for 728
dirty/untracked files are retained under `.temp_files/review_20261023_round14/`,
along with original source/test contents. An observed full-suite failure in
`core/agent/tools/utility-tools.test.ts` extended the scope; runtime source
`utility-gen-tools.ts` was inspected read-only. DFMT unavailability and bounded
native fallback were announced. No dependency, worktree or subagent was added.

## Round 14 — gateway OAuth lifecycle

### Summary

F034–F036 were reproduced and fixed with runnable tests and passing controls.
Late starts are retired; credential writes/deletes are ordered per provider;
concurrent resolvers share one refresh from the read stage onward. Existing
HTTP paths/bodies/responses, credential schema and legacy API-key storage remain.

### Toolchain

Sources: root/gateway `package.json`, `gateway/vitest.config.ts` and existing
OAuth tests. pnpm 12.15.0, TS7 native + TS6 compiler API, Vitest 5.0.5,
ESLint 10, Prettier 3.9.10. Registry latest Vitest 5.0.5 was checked. The existing
Node environment, V8 coverage and thresholds were used. No JS race detector/
sanitizer is configured. Deferred gates force race order without real sleeps;
`setImmediate` only drains runnable continuations.

### Findings

#### F034 — race / ownership — Medium — an old start could revive a retired flow

- Location: `oauth-flow.ts`, `startDeviceFlow` / `signOutProvider`.
- Root cause: ownership was assigned after the endpoint response. A late start
  could register a pollable flow after sign-out or overwrite a newer start.
  The previous poll also remained active while a replacement start was pending.
- Proof (before): `.temp_files/prove_F034_device_start.mjs` → **2 passed /
  5 failed**, `PROBLEM CONFIRMED`; normal login and another-provider controls passed.
- Patch: install attempt identity before the first await, immediately retire the
  previous flow and recheck identity after config/HTTP awaits. Sign-out invalidates
  pending starts; old cleanup cannot remove a newer attempt's identity.
- Proof (after): `.temp_files/verify_F034_device_start.mjs` → **7 passed**,
  three consecutive `FIX VERIFIED` runs; original proof → `PROBLEM NOT REPRODUCED`.
- Regression test: `services/auth/oauth-flow.test.ts`, `device start invocation ownership`.

#### F035 — race / ownership — High — slow credential writes/deletes could corrupt newer state

- Location: the service's poll/refresh/sign-out credential mutations.
- Root cause: generation was checked only before async storage began. A started
  write could finish after sign-out deletion and restore auth; an old slow delete
  or login write could erase a newer account's credential. Severity is High
  because auth could remain after local sign-out appeared complete.
- Proof (before): `.temp_files/prove_F035_auth_write_order.mjs` → **3 passed /
  4 failed**, `PROBLEM CONFIRMED`; serial flow, failure recovery and independent
  provider controls passed.
- Patch: a provider-local write/delete queue. Errors reach their caller without
  poisoning the next mutation. Refresh generation is checked inside the queued operation.
- Proof (after): `.temp_files/verify_F035_auth_write_order.mjs` → **7 passed**,
  three consecutive `FIX VERIFIED` runs; original proof → `PROBLEM NOT REPRODUCED`.
- Regression test: the same suite, `credential storage mutation ordering`.

#### F036 — race — Medium — a delayed read could replay a rotated refresh token

- Location: `resolveAuthForRequest` single-flight boundary.
- Root cause: the shared Promise was registered after auth/config reads. An
  overlapping slow reader could start a second refresh with the old token after
  the first refresh rotated it and removed its entry. Replay could cause grant
  rejection; no real-provider revocation is claimed.
- Proof (before): `.temp_files/prove_F036_refresh_resolution.mjs` → initially
  **2 passed / 2 failed**; the final group including the synchronous cache/commit
  boundary produced **2 passed / 3 failed**, `PROBLEM CONFIRMED`. Retry-after-error
  and old-cleanup/new-generation ownership controls passed.
- The actual repository cache read is synchronous. The added test preserves that
  behavior with real app-settings/core transport: release the pending write and
  invoke a second resolver in the same turn. The old-snapshot resolver sends two
  HTTP grants on original source. The finding does not require an async repository read.
- Patch: single flight owns the whole resolution before its first read; a new
  generation detaches it and cleanup removes only its own Promise.
- Proof (after): `.temp_files/verify_F036_refresh_resolution.mjs` → **5 passed**,
  three consecutive `FIX VERIFIED` runs; original proof → `PROBLEM NOT REPRODUCED`.
- Regression test: `refresh resolution single flight ownership` in the same
  suite and the synchronous cache/commit case in `oauth-flow-lifecycle.test.ts`.

### Not reproduced (dropped)

No unproven candidate was presented as a product defect. The integration fixture
initially used a key incompatible with the route's uppercase normalization: the
normal control returned 400 and two gates timed out. A later diagnostic consumed
the response body and was corrected with `clone()`. These were not product RED
evidence. The corrected fixture on preserved source produced **1 passing control /
4 relevant assertion failures**; current source passed **5/5**. Routes,
app-settings and core HTTP serialization are real; session, repository and
provider transport are fixtures.

The production helper initially failed to initialize its process-local settings
cache; that run is not product evidence. It was corrected to call the actual
startup `initializeSettingsRepo` path. The final local HTTP OAuth/PostgreSQL
run passed 11 checks and restored the original fixture keys.

## Round 15 — a random-number test expectation exposed by the full matrix

### Summary

The matrix after the added synchronous-cache regression stopped because an
existing utility test incorrectly rejected 60. That failed run was not counted
as passing. The source contract and deterministic proof identified a stale expectation.

### Toolchain

The same root/core Vitest 5 configuration and Node environment in
`core/vitest.config.ts` were used. Only the crypto randomness boundary returns a
selected valid draw; production execution, calculation and output paths are real.

### Findings

#### F037 — bug (test contract) — Medium — two tests randomly rejected an inclusive maximum

- Location: `packages/core/src/agent/tools/utility-tools.test.ts`,
  `generateRandomNumberExecutor`.
- Root cause: `utility-gen-tools.ts` documents and implements an inclusive
  integer maximum, while old assertions expected `< 100` / `< 60`. Drawing the
  maximum stopped the matrix; probability is 1/11 for the 50..60 range.
- Proof (before): `.temp_files/prove_F037_random_test_contract.mjs`; forcing the
  largest valid crypto draw produced **6 passed / 2 failed**, `PROBLEM CONFIRMED`.
  Existing count, error and other controls passed.
- Patch: tests only. Assert the inclusive limit and exact 100/60 results. Replace
  the decimal test's probabilistic 20-attempt loop with one fixed fractional draw.
  The changed expectation follows the documented contract and real executor output;
  production random generation is unchanged.
- Proof (after): `.temp_files/verify_F037_random_test_contract.mjs` → **8 passed**,
  three consecutive `FIX VERIFIED` runs; original proof → `PROBLEM NOT REPRODUCED`.
- Regression test: the same eight existing cases; three were made deterministic.

### Not reproduced (dropped)

The production random-number executor was not the cause of this failure. Its
documented inclusive contract works correctly and the source was not changed.

### Validation

| Check / command                                                                                                                                                                      | Result                                                                                                                   |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| New permanent regressions                                                                                                                                                            | 23 new Vitest cases; three existing random cases made deterministic                                                      |
| Four prove/verify helpers                                                                                                                                                            | F034 7, F035 7, F036 5, F037 8 passed; each verifier group passed three consecutive runs                                 |
| `pnpm --filter @ownpilot/gateway test src/services/auth/oauth-flow.test.ts src/services/auth/oauth-flow-lifecycle.test.ts src/routes/auth.test.ts src/services/app-settings.test.ts` | 4 files, 86 passed                                                                                                       |
| `pnpm --filter @ownpilot/core test src/agent/tools/utility-tools.test.ts src/agent/tools/utility-gen-tools.test.ts src/agent/auth/oauth-device.test.ts`                              | 3 files, 319 passed                                                                                                      |
| `pnpm run test --force`                                                                                                                                                              | **32,159 passed / 4 inherited skips / 0 failed**; four packages, 6 uncached tasks                                        |
| Gateway package                                                                                                                                                                      | 498 files, 18,889 passed; the integration file is discovered by the normal suite                                         |
| `pnpm run typecheck --force` / `build --force` / `lint --force`                                                                                                                      | 6 / 4 / 6 successful uncached tasks                                                                                      |
| `pnpm --filter @ownpilot/gateway test:coverage --maxWorkers=2`                                                                                                                       | 87.48% statements / 79.32% branches / 88.14% functions / **88.41% lines**; all thresholds passed                         |
| `pnpm audit --json` / `pnpm outdated -r --format json`                                                                                                                               | 0 advisories at every severity / {}                                                                                      |
| `pnpm install --frozen-lockfile`                                                                                                                                                     | Passed                                                                                                                   |
| `pnpm exec prettier --check` (four changed source/test files) / `git diff --check`                                                                                                   | Passed                                                                                                                   |
| `docker build -t ownpilot-review:round14-20261023 .`                                                                                                                                 | Passed; Node v26.12.1 / PostgreSQL 18.6                                                                                  |
| `production-review.mjs`                                                                                                                                                              | 13/13 real auth/API/DB/mobile checks; no browser exceptions                                                              |
| `run-production-oauth.mjs`                                                                                                                                                           | 11/11; real local HTTP OAuth server and physical PostgreSQL reads; 20 resolvers share one refresh, fixture keys restored |
| `browser-proof.mjs`                                                                                                                                                                  | 16/16 existing panel scenarios, 1440px / 375px; 0 retries/skips/flaky results                                            |

All 13 main checks used source/test fingerprint
`3f80ea4fde8d0dbcb10df92de8557ce052a3f329ebda5c883d7407323966787d`.
Final image: `sha256:ce8a5d2b5ce6ad52ea8a1087319842cd660579df63681f7dd219e0d70c3b7921`.
Commands/logs are in checks.json; complete results are in final-receipt.json.
The failed random-number matrix is retained in test-random-boundary-failure.log
and was not counted as passing.

### Boundaries

- Real OAuth accounts/tokens, paid model calls, hosted CI and deployment: **NOT RUN**.
  This round covers controlled OAuth behavior and local validation.
- Sign-out removes the local OwnPilot OAuth record; upstream grant revocation
  is not claimed. Existing in-flight requests may still receive tokens, but old
  auth cannot reappear after sign-out completes.
- The mutation queue is process-local. Multiple-gateway distributed concurrency
  and a long soak: **NOT RUN**.
- No skips, retries, timeout increases or reduced coverage thresholds were added.

### Working tree

Of 728 initial dirty/untracked files, **726 remained byte-identical**; two existing
OAuth files were deliberately edited. No unexpected baseline change was found.
The previously clean utility-tools.test.ts snapshot matches HEAD. Prior OAuth
regressions, non-random utility tests, auth routes and core OAuth source remain
unchanged. An integration test and this report were added. Final status, task-only
diffs and hashes are in the evidence directory. No commit/push, user-data migration
or volume deletion was performed.

The review app and separate PG18 fixture were stopped. Existing PG16 was untouched;
all volumes were retained. service-cleanup.json records shutdown.

### Next scope

Core OAuth response type/lifetime boundaries and provider identity normalization
across catalog/settings resolution: the boundary from external input to persisted
auth. Next finding ID: F038.
