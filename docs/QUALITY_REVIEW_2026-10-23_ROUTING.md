# OwnPilot activation and model routing review — 23 October 2026

## Round 10 — provider activation

### Summary

The review covered provider enable/disable and process, channel-message and
channel-media routing. Three defect groups were reproduced and fixed: F028
activation ownership, F029 newer-draft preservation during Save/Clear and F030
resetting process overrides that contain only a fallback.

The [previous provider round](QUALITY_REVIEW_2026-10-23_PROVIDERS.md) is the
starting point. Server API contracts, database schema and dependencies were not
changed. Initial status and source snapshots for 718 dirty/untracked files are
retained under `.temp_files/review_20261023_round10/`.

### Toolchain

Root/UI manifests and Vitest/Playwright configuration establish pnpm 12.15.0,
TypeScript 7 native + TS6 compiler API, React 19.3.1, Vite 8.3.5, Vitest 5.0.5,
Playwright 1.64.1, ESLint 10 and Prettier 3.9.10. The current registry version of
Vitest was checked. Existing happy-dom/createRoot and V8 coverage were used;
no tool/dependency was added. No JS race detector is configured; explicit
deferred Promise barriers determine race completion order.

### Findings

#### F028 — race / ownership — Medium — activation conflicted with other writes and old reads

- Location: `ProvidersTab.tsx`, `handleToggle`, config loading and pending writes.
- Root cause: Toggle did not use the provider-local Save/Reset write lock. The
  same intent could be resubmitted or overlap a pending Save. Older config/list
  reads could later revert the new activation value.
- Proof (before): `.temp_files/prove_F028_provider_activation.mjs`; preserved
  source produced **2 passed / 6 failed**. Normal disable/enable and error/retry passed.
- Patch: all writes share the same provider resource and retain their operation
  kind. Buttons and config loading for that provider are blocked while activation
  is pending. Earlier config reads for that provider are invalidated. After
  success, the authoritative list is read again; older list results cannot apply.
  Other providers remain independent. The toggle exposes an accessible switch state.
- Proof (after): `.temp_files/verify_F028_provider_activation.mjs` → **8 passed**,
  three consecutive `FIX VERIFIED` runs; original proof → `PROBLEM NOT REPRODUCED`.
- Regression test: `packages/ui/src/components/ProvidersTab.test.tsx`.

## Round 11 — model routing writes and fallback

### Findings

#### F029 — race / ownership — Medium — a save response could overwrite a newer model selection

- Location: `ModelRoutingPage.tsx`, process and channel/kind Save/Clear handlers.
- Root cause: returned routing unconditionally replaced the draft. A model
  selected after submission was lost and the form was incorrectly marked clean.
  With no Clear pending state, Save and Clear could run concurrently.
- Proof (before): `.temp_files/prove_F029_routing_ownership.mjs`; the final
  preserved-source run produced **11 passed / 12 failed**. Normal Save/Clear,
  Save and Clear error/retry and independent-resource controls passed for all
  three resource types.
- Patch: capture the submitted routing object. Update the server's effective
  resolution while retaining later local edits as dirty. A write key per process
  or channel/kind prevents conflicting Save/Clear operations. Clear exposes pending
  state; failure releases its lock and flag. Channel text/media and different
  processes do not block one another.
- Proof (after): `.temp_files/verify_F029_routing_ownership.mjs` → **23 passed**,
  three consecutive `FIX VERIFIED` runs; original proof → `PROBLEM NOT REPRODUCED`.
- Regression test: `packages/ui/src/pages/ModelRoutingPage.test.tsx`.

#### F030 — UI behavior — Low — a fallback-only process had no Clear action

- Location: the same page's `hasProcessConfig` condition.
- Root cause: it checked only the primary provider/model, excluding fallback
  fields. The channel form already handled the equivalent case correctly.
- Proof (before): `.temp_files/prove_F030_fallback_clear.mjs` → **2 passed /
  4 failed**. Clear was missing for four processes; empty-process and fallback-only
  channel controls passed.
- Patch: all four override fields determine Clear visibility.
- Proof (after): `.temp_files/verify_F030_fallback_clear.mjs` → **6 passed**,
  three consecutive `FIX VERIFIED` runs; original proof → `PROBLEM NOT REPRODUCED`.
- Regression test: four processes and two controls in the permanent routing suite.

### Not reproduced (dropped)

No unverified candidate was presented as a product defect. New tests failed on
preserved source before production changes. A read-only Vite load overlay was
used; old source was not temporarily restored in the shared checkout.

### Validation

| Check                                              | Result                                                                                                        |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| New permanent Vitest cases                         | 37 cases; three verifiers passed three consecutive runs each                                                  |
| Focused provider/routing + prior provider controls | 3 files, 65 passed                                                                                            |
| Full uncached matrix                               | **32,099 passed, 4 inherited skips, 0 failed**; four packages                                                 |
| UI package                                         | 163 files, 2,499 passed, 1 inherited skip                                                                     |
| UI V8 coverage                                     | 58.12% statements / 53.01% branches / 50.11% functions / **59.53% lines**                                     |
| Build / typecheck / lint                           | 4 / 6 / 6 successful tasks; all uncached                                                                      |
| Frozen install / scoped format / git diff --check  | Passed                                                                                                        |
| Dependency audit / outdated                        | 0 advisories at every severity; outdated result {}                                                            |
| Final Linux image                                  | Node v26.12.1, PostgreSQL 18.6; build passed                                                                  |
| Production auth/API/database/mobile smoke          | 13/13 passed; no browser exceptions                                                                           |
| Real gateway provider config writes/reads          | 8/8 passed; activation visibility through a new GET and restoration of the original override                  |
| Old-image browser controls                         | 6 prior controls passed; 4 new activation/routing scenarios failed at the intended write-ownership assertions |
| Final-image browser controls                       | **10/10 passed**, 1440px/375px; no retries/skips/flaky results                                                |
| Required panel-smoke discovery                     | Auth setup + 10 panel tests in 4 files; new scenarios are in the correct project                              |

Commands and complete output are in `checks.json` and the corresponding logs.
Local source/test evidence, Docker builds and real-account provider access are
separate validation boundaries.

### Boundaries

- Real paid completions, OAuth and external-channel accounts were not tested.
  Browser provider/routing I/O is a controlled fixture; panel/auth use the real gateway.
- Write locks protect one resource in this panel instance, not server
  versioning/transactions across independent clients.
- The full lifecycle of initial routing data loading is outside this round.
- UI line coverage does not cover every panel interaction. Coverage was rerun
  for UI only; all tests ran in the four-package full matrix.
- Hosted CI, publication, PG18 data migration and a long soak were not run.
- No skips, timeout increases, automatic retries or reduced coverage thresholds were added.
- DFMT was unavailable; bounded native fallback was announced. State was checked
  after interruption; completed mutations were not blindly repeated.

### Working tree

Starting revision: `eb4c27f29d4d12778621a83e49cd673cd8b62239`. Of the initial dirty
files, **714 remained byte-identical; 4 were deliberately edited.** No unexpected
baseline difference was found. Prior provider regressions, browser scenarios and
other Playwright settings were preserved by hash. `preservation.json` records the
comparison; `task-only-provider.diff` and `task-only-routing.diff` isolate this
round's source changes. No commit, push, database migration or volume deletion
was performed. Review app and PostgreSQL 18 fixture services were stopped after
checks; the original PostgreSQL 16 instance and all volumes were retained.

### Next scope

Initial loading/reopening and provider authentication screens remain outside
this round's live-account and complete-lifecycle certification.

Evidence directory: `.temp_files/review_20261023_round10/`. `final-receipt.json`
and `source-fingerprints.json` associate validation with source. Every main
command used the same source fingerprint.

[375px routing draft](../.temp_files/review_20261023_round10/model-routing-375.png) ·
[1440px routing draft](../.temp_files/review_20261023_round10/model-routing-1440.png)
