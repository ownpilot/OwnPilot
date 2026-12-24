# OwnPilot quality review — 23 October 2026

## Round 6 — panel provider/model selection and request lifecycle

### Summary

Continuing the previous review, three user-flow defects were reproduced and
fixed. Model selection now starts one streaming generation; cancelled requests
cannot change the newer result or loading state; and the selected provider/model
is sent in the POST JSON body read by the gateway. Permanent tests and evidence
are retained under `.temp_files/review_20261023/`.

The [previous comprehensive review](QUALITY_REVIEW_2026-10-22.md) is the starting
point for this report. This round does not certify every external integration live.

### Toolchain

Sources: `package.json`, `packages/ui/package.json`, `packages/ui/vitest.config.ts`
and `packages/gateway/vitest.config.ts`: pnpm 12.15.0, React 19.3.1, Vite 8.3.5,
Vitest 5.0.5, the TypeScript 7 native compiler and TypeScript 6 compiler API,
ESLint 10 and Prettier 3.9.10. The installed Vitest version was checked against
the npm registry. Existing V8 coverage was used; no dependency was added.
No JavaScript race detector is configured. Deferred Promise/stream reads were
released explicitly; the race tests do not rely on arbitrary delays.

### Findings

#### F020 — race — Medium — model selection cancelled its own generation

- Location: `packages/ui/src/components/AIBriefingCard.tsx`, `handleModelChange`
  and the model-dependent effect.
- Root cause: the handler started streaming generation, then the effect observing
  the model change cancelled the same controller and started a second cached GET.
- Proof (before): `.temp_files/prove_F020_briefing_selection.mjs` → 1 passed,
  2 failed; the normal refresh control passed. Selecting the same model also
  cancelled generation through an unnecessary object identity change.
- Patch: the effect owns generation for a different model; selecting the same
  model starts one direct refresh. The persisted selection format/API is unchanged.
- Proof (after): `.temp_files/verify_F020_briefing_selection.mjs` → 3 passed,
  `FIX VERIFIED` in three consecutive runs. Original proof → `PROBLEM NOT REPRODUCED`.
- Regression test: `packages/ui/src/components/AIBriefingCard.test.tsx`.

#### F021 — race / ownership — Medium — an old request could change newer state

- Location: the same component's `fetchBriefing`, post-await updates and `finally`.
- Root cause: responses were not checked for current request ownership after
  abort. An old response could overwrite the newer provider result; its `finally`
  could end the newer generation's loading/streaming state. An old stream reader
  could remain locked and pending after replacement or unmount.
- Proof (before): `.temp_files/prove_F021_briefing_ownership.mjs` → the initial
  three scenarios produced 3 passed / 3 failed. Added late-stream-response and
  unmount-with-active-reader boundaries also failed on preserved original source:
  3 passed / 5 failed. The final intermediate-state case showed old stream text
  under the new model while its cached response was pending; the final original
  source result was 3 passed / 6 failed.
- Patch: request-local controller, post-await identity/abort checks, final-state
  updates only from the current request, reader cancellation on abort and
  `releaseLock`. Each new request initializes its own loading/streaming state and text.
- Proof (after): `.temp_files/verify_F021_briefing_ownership.mjs` → 9 passed,
  `FIX VERIFIED` in three consecutive runs. Original proof → `PROBLEM NOT REPRODUCED`.
- Regression test: the same permanent component suite covers old responses,
  old aborts, provider changes, late streams, unmount, cached/streaming transitions
  and valid error/retry controls.

#### F022 — input-handling — Medium — the stream did not receive the selected provider/model

- Location: `packages/ui/src/api/endpoints/misc.ts`, `dashboardApi.briefingStream`.
- Root cause: query parameters used for the cached GET were also passed as query
  parameters to the POST stream call, leaving its JSON body `{}`. The existing
  gateway contract in `routes/dashboard.ts` reads the selection from JSON.
- Proof (before): `.temp_files/prove_F022_briefing_wire.mjs` → 1 passed /
  3 failed; the fetch boundary received an empty body through the real API client.
  The default empty POST was the passing control.
- Patch: only provider/model move into the body; the function signature, signal,
  headers and query options remain supported. The backend contract is unchanged.
- Proof (after): `.temp_files/verify_F022_briefing_wire.mjs` → 4 passed,
  `FIX VERIFIED` in three consecutive runs. Original proof → `PROBLEM NOT REPRODUCED`.
- Regression test: `packages/ui/src/api/endpoints/briefing-contract.test.ts`;
  default/full/partial selections, signal/header forwarding and unrelated fields.
- Browser regression: `packages/ui/e2e/dashboard.spec.ts`, at 1440px and 375px.
  Real panel/auth navigation verifies model selection, one gated stream, the JSON
  body and the final Model B result. Provider I/O is a controlled fixture.

### Not reproduced (dropped)

No unverified candidate was presented as a fix. SSE formatting and the real
gateway POST contract were checked against source; that contract was not changed.

## Round 7 — a timezone test exposed by the full suite

### Summary

The full uncached run failed one existing Pomodoro test. Production correctly
used the local day, while the test expected the UTC day. At local time 01:31 the
dates differed. This was not counted as a production defect; the incorrect,
clock-dependent test expectation was fixed.

### Findings

#### F023 — bug in test — Low — incorrect date expectation after midnight

- Location: `packages/gateway/src/db/repositories/pomodoro.test.ts`, the
  no-argument `getDailyStats` test.
- Root cause: despite the local-day regression immediately above it, the test
  used `toISOString()` to expect a UTC day and depended on the real clock.
- Proof (before): `pomodoro-proof.mjs red` → 3 passed / 1 failed at fixed
  23 October 00:30 Europe/Kyiv. The old expected UTC date was 22 October;
  the correct queried local date was 23 October. The earlier full run is retained
  as `test-before-F023.log`.
- Patch: fixed local 00:30 and 23:30 with an explicit 23 October expectation;
  fake Date is restored after each test. Production and the existing local-day
  regression remain unchanged.
- Proof (after): `.temp_files/verify_F023_pomodoro_clock.mjs` → 5 passed,
  `FIX VERIFIED` in three consecutive runs. Original proof → `PROBLEM NOT REPRODUCED`.
- Regression test: the same repository suite; all 53 tests passed.

### Validation

`checks.json` records the commands and results; complete logs are in the same
evidence directory. Final checks used the same source fingerprint; see
`final-receipt.json` and `source-fingerprints.json`.

| Check                                             | Result                                                                    |
| ------------------------------------------------- | ------------------------------------------------------------------------- |
| Focused UI/API/dashboard tests                    | 5 files, 255 passed                                                       |
| UI package tests                                  | 161 files, 2,440 passed, 1 inherited skip                                 |
| Pomodoro repository tests                         | 53 passed                                                                 |
| New regressions                                   | 16 UI/API cases and two fixed-clock Pomodoro boundaries                   |
| Full uncached matrix                              | **32,040 passed, 4 inherited skips, 0 failed**; four packages             |
| UI coverage                                       | 57.67% statements / 52.61% branches / 49.66% functions / **59.02% lines** |
| Build / typecheck / lint                          | 4 / 6 / 6 successful tasks; all uncached                                  |
| Frozen install / scoped format / git diff --check | Passed                                                                    |
| Dependency security / freshness checks            | 0 advisories at every severity; outdated result {}                        |
| Production image                                  | Linux, Node 26.12.1 + PostgreSQL 18; build passed                         |
| Production API/auth/database/mobile checks        | 13/13 passed; no browser exceptions                                       |
| Permanent panel Playwright scenarios              | 4/4 passed, including 1440px/375px model selection; no retries/skips      |

### Boundaries

- DFMT MCP tools were unavailable; bounded native fallback was announced.
- Live paid provider/OAuth/external-channel accounts were not tested. Browser
  model generation uses a fixture and does not prove real provider availability.
- Existing PostgreSQL 16 data was not migrated; a separate PostgreSQL 18 review
  database was used. Hosted CI, publication and deployment were not run.
- No skips, timeout increases, retries or reduced coverage thresholds were added.
- Coverage was rerun for UI only in this round. Tests do not cover every panel
  interaction; UI line coverage is 59.02%.

### Working tree

Starting revision: `eb4c27f29d4d12778621a83e49cd673cd8b62239`. The starting status
and hashes of 711 files were retained. Other work, including the existing CSV
export and channel-mapping fixes, was not reverted. **708 initial files remained
byte-identical; 3 files were deliberately edited.** No unexpected baseline change
was found; see `preservation.json`. Existing endpoint/browser test changes were
also checked by hash. Review services were stopped after validation; the original
PostgreSQL 16 instance and all volumes were retained. No commit/push was made.

### Next scope

Remaining panel data-refresh and provider-settings cancel/reopen flows should
be checked against the same ownership contract.

Browser evidence: `briefing-model-1440.png`, `briefing-model-375.png`,
`production-dashboard-desktop.png` and `production-dashboard-mobile.png`.
Screenshots using fixture provider calls must be interpreted within that boundary.
