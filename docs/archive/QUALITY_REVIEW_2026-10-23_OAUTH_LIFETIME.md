# OwnPilot OAuth request lifetime and polling review — 23 October 2026

## Setup evidence

Scope: `core/src/agent/auth/oauth-device.ts`, gateway `services/auth/oauth-flow.ts`
and colocated tests. Root AGENTS.md was read; no nearer instructions were found.
Starting revision: `eb4c27f29d4d12778621a83e49cd673cd8b62239`. Initial status/hashes
for 737 dirty/untracked files and original scoped source/tests are retained under
`.temp_files/review_20261023_round18/`. RED uses a read-only overlay; source was
not restored in the shared checkout. DFMT unavailability and bounded native
fallback were announced. No dependency, worktree or subagent was added.

## Round 18 — core OAuth HTTP request lifetime

### Summary

F041 bounds OAuth start/poll/refresh requests through response-body consumption
and supports caller abort. A nonresponsive provider can no longer keep the
resolver Promise pending indefinitely. Form paths/bodies and normal result shapes
remain unchanged; backward compatible `signal` / `timeoutMs` options were added.

### Toolchain

Root/core/gateway manifests, both Vitest configs and nearest tests were read.
pnpm 12.15.0, TS7 native + TS6 API, Vitest 5.0.5, ESLint 10, Prettier 3.9.10;
registry latest Vitest 5.0.5 was checked. Existing Node environment and V8
coverage were used; no JS race detector/sanitizer is configured. Proofs use fake
timers and explicit deferred gates, not runner timeouts or real sleeps. Existing
web-fetch/dynamic-tool-sandbox HTTP bounds are 30 seconds; the new default is
also 30 seconds.

### Findings

#### F041 — bug / resource-lifetime — Medium — OAuth HTTP and body reads could wait without a bound

- Location: `oauth-device.ts`, all three public HTTP functions.
- Root cause: fetch and JSON/text reads were awaited without a deadline or caller
  cancellation. The gateway's shared refresh resolver could remain blocked.
  Receiving headers did not mean body consumption had finished.
- Proof (before): `.temp_files/prove_F041_oauth_lifetime.mjs` → **6 passed /
  19 failed**, `PROBLEM CONFIRMED`. Three normal successes and three transport-error
  controls passed; stalled fetch/body gates were released before assertions.
- Patch: shared HTTP lifecycle, default 30,000ms and positive integer timeoutMs
  up to 2,147,483,647. AbortSignal is forwarded to transport; the Promise settles
  within its deadline even if a custom fetch ignores abort. The deadline remains
  active through body consumption. Finally removes timers and caller/internal
  listeners. Timeout rejects with `TimeoutError`; caller cancellation retains
  the original reason.
- Proof (after): `.temp_files/verify_F041_oauth_lifetime.mjs` → **25 passed**,
  three consecutive `FIX VERIFIED` runs; original proof → `PROBLEM NOT REPRODUCED`.
  Cases also verify that native listener counts and fake timer counts return to zero.
- Regression test: `core/src/agent/auth/oauth-device.test.ts`, `OAuth request lifetime`.

### Not reproduced (dropped)

Normal responses and transport rejections were not reported as defects. The fix
does not claim to force custom-fetch external I/O to stop: it forwards a signal
and bounds the helper's own Promise/lifecycle.

### Validation

F041 passed 25 verifier cases in three consecutive runs; the shared final
validation table covers both rounds.

### Boundaries

The new signal support belongs to the core API. UI Cancel → gateway → provider
abort propagation, real OAuth accounts and upstream grant revocation are not claimed.

### Working tree

Prior core OAuth regressions were preserved; initial/final hashes appear in the
shared Working tree section.

### Next scope

Gateway polling ownership and expiry; Round 19 covers these boundaries.

## Round 19 — device poll ownership and expiry

### Summary

F042 shares concurrent polls through provider HTTP and credential persistence.
F043 prevents a new token request at the exact expiry deadline.

### Toolchain

The same gateway Node/Vitest 5 and V8 configuration is used. Explicit completion
gates force races; a fixed UTC fake clock drives expiry. Gateway integration
checks ran after rebuilding current core source.

### Findings

#### F042 — race / ownership — Medium — overlapping poll results competed to update one flow

- Location: `oauth-flow.ts`, `pollPendingDeviceFlow`, restart/sign-out cleanup.
- Root cause: every caller invoked pollForToken independently. Once one result
  deleted the flow, another valid result became stale. slow_down was added twice,
  and a caller arriving during credential persistence could not share the login result.
- Proof (before): `.temp_files/prove_F042_poll_ownership.mjs` → **3 passed /
  7 failed**, `PROBLEM CONFIRMED`. One-caller, sign-out and independent-provider
  controls passed.
- Patch: one Promise per current flow, shared through HTTP and storage completion.
  Restart/sign-out detaches its slot; finally removes only its own Promise.
  A later caller can retry the same flow after a transport failure.
- Proof (after): `.temp_files/verify_F042_poll_ownership.mjs` → **10 passed**,
  three consecutive `FIX VERIFIED` runs; original proof → `PROBLEM NOT REPRODUCED`.
- Regression test: `gateway/src/services/auth/oauth-flow.test.ts`,
  `device poll single flight ownership`.

#### F043 — input-boundary — Low — a new token request was sent at the exact expiry deadline

- Location: the same service's expiry check.
- Root cause: `Date.now() > expiresAtMs` allowed polling at equality.
- Proof (before): `.temp_files/prove_F043_poll_expiry.mjs` → **4 passed /
  1 failed**, `PROBLEM CONFIRMED`. Before/after deadline, restart and valid late
  token replies are positive controls.
- Patch: use `>=` only when starting a new poll. A valid token response to a poll
  started before expiry is still accepted when it arrives later.
- Proof (after): `.temp_files/verify_F043_poll_expiry.mjs` → **5 passed**,
  three consecutive `FIX VERIFIED` runs; original proof → `PROBLEM NOT REPRODUCED`.
- Regression test: the same file, `device poll expiry boundary`.

### Not reproduced (dropped)

Rejecting a valid token from a pre-deadline poll solely because its HTTP response
arrived late was not established as correct behavior; existing acceptance remains.

### Validation

| Check / command                                                                                                                                                                                                                        | Result                                                                                                              |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| New permanent Vitest cases                                                                                                                                                                                                             | 40 cases; three verifiers passed three consecutive runs each (25 / 10 / 5)                                          |
| `pnpm --filter @ownpilot/core test src/agent/auth/oauth-device.test.ts`                                                                                                                                                                | 79 passed; 54 previous cases unchanged                                                                              |
| `pnpm --filter @ownpilot/core build`                                                                                                                                                                                                   | Current core rebuilt before gateway checks                                                                          |
| `pnpm --filter @ownpilot/gateway test src/services/auth/oauth-provider-identity.test.ts src/services/auth/oauth-flow.test.ts src/services/auth/oauth-flow-lifecycle.test.ts src/routes/auth.test.ts src/services/app-settings.test.ts` | 5 files, 119 passed                                                                                                 |
| `pnpm run test --force`                                                                                                                                                                                                                | **32,256 passed / 4 inherited skips / 0 failed**; 6 uncached tasks                                                  |
| Core / gateway packages                                                                                                                                                                                                                | 165 / 499 files; 10,352 / 18,922 passed                                                                             |
| `pnpm run typecheck --force` / `build --force` / `lint --force`                                                                                                                                                                        | 6 / 4 / 6 successful uncached tasks                                                                                 |
| `pnpm --filter @ownpilot/core test:coverage --maxWorkers=2`                                                                                                                                                                            | 93.03% statements / 86.84% branches / 92.63% functions / **93.99% lines**                                           |
| `pnpm --filter @ownpilot/gateway test:coverage --maxWorkers=2`                                                                                                                                                                         | 87.52% statements / 79.4% branches / 88.19% functions / **88.46% lines**                                            |
| Coverage thresholds                                                                                                                                                                                                                    | Existing thresholds passed for both packages; none lowered                                                          |
| `pnpm audit --json` / `pnpm outdated -r --format json`                                                                                                                                                                                 | 0 advisories at every severity / {}                                                                                 |
| `pnpm install --frozen-lockfile` / scoped Prettier / `git diff --check`                                                                                                                                                                | Passed                                                                                                              |
| `docker build -t ownpilot-review:round18-20261023 .`                                                                                                                                                                                   | Passed; Node 26.12.1 / PostgreSQL 18.6                                                                              |
| `run-production-lifetime.mjs`                                                                                                                                                                                                          | 17/17 real native HTTP timeout/body/abort connection-close, shared poll/SQL write and exact-expiry checks           |
| `production-review.mjs`                                                                                                                                                                                                                | 13/13 real auth/API/DB/mobile checks; no page exceptions                                                            |
| `run-production-oauth.mjs`                                                                                                                                                                                                             | 11/11 real local HTTP OAuth/PG checks; 20 resolvers share one refresh                                               |
| `run-production-route-oauth.mjs`                                                                                                                                                                                                       | 16/16 real session/route/catalog/agent/HTTP OAuth/physical PG checks; malformed responses did not write credentials |
| `browser-proof.mjs`                                                                                                                                                                                                                    | 16/16 existing panel scenarios (1440/375px); 0 retries/skips/flaky results                                          |

Source/test fingerprint for all 15 main checks:
`446740711854b30958b14bf624e2ec56869ee0a424d59aec5096ddf8a335269b`.
Final image: `sha256:849b59fbdaad825d628170f078a415f31898541077f38ec69f40bd743fb5232c`;
the running container was matched to that image. Original RED sources, before/red
JSON/logs, repeated results, command receipts and source-fingerprints.json are
retained in the evidence directory.

### Boundaries

- Real OAuth accounts, paid model calls, upstream revocation, hosted CI and
  deployment: **NOT RUN**. A controlled local provider is used.
- Core abort support does not revoke authorization already committed upstream.
  A custom fetch that ignores abort must terminate its own external resource.
- Multiple gateways and a long soak: **NOT RUN**. Poll ownership is process-local.
- UI/server disconnect forwarding and complete timeout retry/backoff were not
  certified; existing transport-failure behavior remains.
- No test skips/retries, increased test timeouts or reduced coverage thresholds were added.

### Working tree

Of 737 initial dirty/untracked files, **733 remained byte-identical**; four
existing source/test files were deliberately edited in scope. No unexpected
baseline change was found. Prior core OAuth and gateway lifecycle regressions
were preserved; auth routes/tests were unchanged. Initial snapshots match the
baseline. Final status, task-only diffs and hashes are retained. No commit/push,
user-data migration or volume deletion was performed.

The review app and separate PG18 fixture were stopped. Existing PG16 was untouched;
all volumes were retained. service-cleanup.json records shutdown.

### Next scope

Gateway HTTP disconnect/abort forwarding and poll transport timeout/backoff,
to handle client cancellation and transient provider failures across the chain.
Next finding ID: F044.
