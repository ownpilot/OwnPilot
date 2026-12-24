# OwnPilot OAuth response and provider identity review — 23 October 2026

## Setup evidence

Scope: `core/src/agent/auth/oauth-device.ts`, gateway `routes/auth.ts`,
`services/app-settings.ts` and nearest tests. Existing `services/auth/oauth-flow.ts`
and tests were read as contract controls and not changed. Root AGENTS.md was read;
no nearer instructions were found. Starting revision:
`eb4c27f29d4d12778621a83e49cd673cd8b62239`. Initial hashes/status for 731
dirty/untracked files and original scoped contents are retained under
`.temp_files/review_20261023_round16/`. RED replay used a read-only Vite load
overlay; shared source was not restored. DFMT unavailability was announced.
No dependency, worktree, subagent or data migration was added.

## Round 16 — OAuth response contract

### Summary

F038–F039 fix malformed responses being accepted as successful login/token data
and polling throwing on JSON null. Tests exercise the real core HTTP parser;
only the fetch boundary is a fixture.

### Toolchain

Root/core/gateway package.json, both Vitest configs and existing OAuth suites were
read. pnpm 12.15.0, TS7 native + TS6 compiler API, Vitest 5.0.5, ESLint 10,
Prettier 3.9.10; registry latest Vitest 5.0.5 was checked. The Node environment
and existing V8 thresholds were used. No JS race detector/sanitizer is configured;
these findings concern input and identity contracts and use no sleep-based tests.
Gateway tests ran after rebuilding current core source.

Protocol references: [RFC8628 §3.2](https://www.rfc-editor.org/rfc/rfc8628#section-3.2)
defines device-response fields and the default polling interval;
[RFC6749 §5.1](https://www.rfc-editor.org/rfc/rfc6749#section-5.1) defines token JSON
fields and [§A.14](https://www.rfc-editor.org/rfc/rfc6749#appendix-A.14) defines
expires_in syntax. Required fields and lifetimes were checked against these contracts.

### Findings

#### F038 — input-handling — Medium — a malformed device response could become flow data

- Location: `oauth-device.ts`, `startDeviceAuthorization`.
- Root cause: TypeScript casts substituted for runtime validation. A null body
  threw TypeError; blank codes, non-URI verification values, negative/zero,
  incorrectly typed or Date-overflowing lifetimes could become successful responses.
- Proof (before): `.temp_files/prove_F038_device_response.mjs` → **6 passed /
  17 failed**, `PROBLEM CONFIRMED`; replaying preserved source reproduced it.
  Valid responses, unknown metadata, omitted timing defaults and the Google URL
  alias passed. The valid control includes a positive fractional interval of 0.5.
- Patch: require a JSON object, nonblank codes and an HTTP(S) verification URI;
  expiry must be a positive integer, interval a positive finite number, and both
  must be Date-representable. Existing omitted-expiry 900 / interval 5 defaults
  remain for compatibility, so full RFC conformance is not claimed. Positive
  fractional intervals remain supported.
- Proof (after): `.temp_files/verify_F038_device_response.mjs` → **23 passed**,
  three consecutive `FIX VERIFIED` runs; original proof → `PROBLEM NOT REPRODUCED`.
- Regression test: `core/src/agent/auth/oauth-device.test.ts`,
  `device authorization response validation`.

#### F039 — input-handling — Medium — invalid token responses could be reported as success

- Location: `pollForToken`, `refreshAccessToken`, `tokenFromJson` in the same module.
- Root cause: a string-type check accepted empty tokens; malformed expiry could
  be persisted or silently dropped. Null JSON threw during polling, and object
  error fields violated the string result contract.
- Proof (before): `.temp_files/prove_F039_token_response.mjs` → **3 passed /
  13 failed**, `PROBLEM CONFIRMED`. Normal/minimal tokens, zero expiry and
  pending/terminal string-error controls passed.
- Patch: shared JSON/token/expiry validation; polling returns `invalid_response`
  and refresh throws a clear error. Error codes/descriptions remain strings.
  Missing expiry, immediate expiry 0, valid optional metadata and form bodies remain supported.
- Proof (after): `.temp_files/verify_F039_token_response.mjs` → **16 passed**,
  three consecutive `FIX VERIFIED` runs; original proof → `PROBLEM NOT REPRODUCED`.
- Regression test: the same file, `OAuth token response validation`.

### Not reproduced (dropped)

Compatibility boundaries were not counted as defects: the existing 900-second
default for omitted device expiry, missing token expiry and positive fractional
polling intervals remain. Unknown metadata is neither rejected nor reported as
a defect. Numeric-string expiry previously disappeared silently; it now produces
an explicit malformed-response error.

### Validation

F038/F039 verifiers passed 23/16 cases in three consecutive runs each. The shared
validation table below covers both rounds on the same final source.

### Boundaries

Real provider accounts and paid calls: **NOT RUN**; fetch is controlled.
Real local HTTP/PostgreSQL final-image checks appear in the shared table.

### Working tree

Prior core OAuth cases were preserved by byte comparison; initial/final hashes
are recorded in the shared Working tree section.

### Next scope

Stable provider identity across API/catalog/agent boundaries; Round 17 covers this.

## Round 17 — provider identity across API, catalog and agent

### Summary

F040 fixes panel OAuth records and the chat resolver using different provider
keys. Tests exercise real routes, catalog, orchestration and app-settings;
session/repository/provider HTTP boundaries are fixtures.

### Toolchain

The same gateway Node/Vitest 5 configuration is used. Actual catalog entries
`github-models` and `openai` are controls. Layers were tested with the current core build.

### Findings

#### F040 — bug / data identity — High — provider-name transformation hid OAuth records from the agent

- Location: `gateway/routes/auth.ts` and `gateway/services/app-settings.ts`.
- Root cause: sanitizeProviderName, intended for environment-variable names, was
  applied to storage/catalog IDs. For example, `github-models` → `GITHUBMODELS`;
  list/config, login/chat resolution and sign-out therefore used different keys.
  Severity is High because a completed login could not be used by the agent and
  a different record could be deleted; no live security breach is claimed.
- Proof (before): `.temp_files/prove_F040_provider_identity.mjs` → **5 passed /
  13 failed**, `PROBLEM CONFIRMED`. Actual catalog, exact uppercase custom ID,
  canonical precedence, invalid !!! and unknown-lookalike controls passed.
- Patch: validate provider IDs without removing dots, hyphens or case; resolve
  known catalog case aliases to the catalog ID. New config/auth writes use that
  ID. Old uppercase/folded OAuth keys are read and cleared only when uniquely
  attributable to one catalog ID. Canonical records win; API keys remain intact.
  Unknown/ambiguous legacy keys are not guessed.
- Wire boundary: the incorrect uppercase API `provider` value is corrected;
  envelopes, endpoints and credential/config schemas are unchanged. No migration ran.
- Proof (after): `.temp_files/verify_F040_provider_identity.mjs` → **18 passed**,
  three consecutive `FIX VERIFIED` runs; original proof → `PROBLEM NOT REPRODUCED`.
- Regression test: `gateway/src/services/auth/oauth-provider-identity.test.ts`.
  Two old uppercase route expectations were aligned with the correct ID contract.

### Not reproduced (dropped)

Ownership of legacy folded keys outside the catalog or matching multiple IDs
was not established; those records were not automatically migrated or deleted.
No unverified candidate was presented as a product defect.

### Validation

| Check / command                                                                                                                                                                                                                        | Result                                                                                                              |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| New permanent Vitest cases                                                                                                                                                                                                             | 57 cases; three verifiers passed three consecutive runs each (23 / 16 / 18)                                         |
| `pnpm --filter @ownpilot/core test src/agent/auth/oauth-device.test.ts`                                                                                                                                                                | 54 passed; 15 previous cases unchanged                                                                              |
| `pnpm --filter @ownpilot/core build`                                                                                                                                                                                                   | Current core rebuilt before gateway checks                                                                          |
| `pnpm --filter @ownpilot/gateway test src/services/auth/oauth-provider-identity.test.ts src/services/auth/oauth-flow.test.ts src/services/auth/oauth-flow-lifecycle.test.ts src/routes/auth.test.ts src/services/app-settings.test.ts` | 5 files, 104 passed                                                                                                 |
| `pnpm run test --force`                                                                                                                                                                                                                | **32,216 passed / 4 inherited skips / 0 failed**; 6 uncached tasks                                                  |
| Core / gateway packages                                                                                                                                                                                                                | 165 / 499 files; 10,327 / 18,907 passed                                                                             |
| `pnpm run typecheck --force` / `build --force` / `lint --force`                                                                                                                                                                        | 6 / 4 / 6 successful uncached tasks                                                                                 |
| `pnpm --filter @ownpilot/core test:coverage --maxWorkers=2`                                                                                                                                                                            | 93.02% statements / 86.82% branches / 92.61% functions / **93.98% lines**                                           |
| `pnpm --filter @ownpilot/gateway test:coverage --maxWorkers=2`                                                                                                                                                                         | 87.52% statements / 79.39% branches / 88.18% functions / **88.45% lines**                                           |
| Coverage thresholds                                                                                                                                                                                                                    | Existing thresholds passed for both packages; none lowered                                                          |
| `pnpm audit --json` / `pnpm outdated -r --format json`                                                                                                                                                                                 | 0 advisories at every severity / {}                                                                                 |
| `pnpm install --frozen-lockfile` / scoped Prettier / `git diff --check`                                                                                                                                                                | Passed                                                                                                              |
| `docker build -t ownpilot-review:round16-20261023 .`                                                                                                                                                                                   | Passed; Node 26.12.1 / PostgreSQL 18.6                                                                              |
| `production-review.mjs`                                                                                                                                                                                                                | 13/13 real auth/API/DB/mobile checks; no page exceptions                                                            |
| `run-production-oauth.mjs`                                                                                                                                                                                                             | 11/11 real local HTTP OAuth/PG checks; 20 resolvers share one refresh                                               |
| `run-production-route-oauth.mjs`                                                                                                                                                                                                       | 16/16 real session/route/catalog/agent/HTTP OAuth/physical PG checks; malformed responses did not write credentials |
| `browser-proof.mjs`                                                                                                                                                                                                                    | 16/16 existing panel scenarios (1440/375px); 0 retries/skips/flaky results                                          |

Source/test fingerprint for all 15 main checks:
`3e4cade112215585eb0308928d94115f2794598a267805293ac4eb6640897639`.
Final image: `sha256:15d4c6a62a12aa82d604b9dbe8522c13e7d0dd49ffed6d61e0ce313f8f838ca7`;
the running container was matched to that image. Original RED sources, before/red
JSON/logs, repeated verifier results, command receipts and source-fingerprints.json
are retained in the evidence directory.

### Boundaries

- Real OAuth accounts, paid model calls, hosted CI and deployment: **NOT RUN**;
  validation uses controlled HTTP providers and local tests.
- Upstream grant revocation, multiple gateways and a long soak: **NOT RUN**.
- Numeric-string JSON expiry now produces a malformed error; valid JSON numbers
  and positive fractional polling intervals remain supported.
- Existing omitted device expiry 900 is retained; full RFC conformance or support
  for every provider-specific extension is not claimed.
- No skips/retries, timeout increases or reduced coverage thresholds were introduced.

### Working tree

Of 731 initial dirty/untracked files, **730 remained byte-identical**; existing
app-settings.ts was deliberately edited. No unexpected baseline change was found.
Other edited tracked files were initially clean and their snapshots match HEAD.
Prior core OAuth tests and gateway lifecycle source/tests were preserved. Two
route expectations changed for the F040 ID contract. The identity integration
test and this report were added. Final status, task-only diffs and hashes are
retained. No commit/push, user-data migration or volume deletion was performed.

The review app and separate PG18 fixture were stopped; existing PG16 and every
volume were retained. service-cleanup.json records shutdown.

### Next scope

Provider request timeout/abort and gateway device-flow polling/expiry boundaries,
to verify how valid flows end after external network failures. Next finding ID: F041.
