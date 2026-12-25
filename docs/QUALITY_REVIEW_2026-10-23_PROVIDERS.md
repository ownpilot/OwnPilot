# OwnPilot provider settings review — 23 October 2026

## Round 8 — editor ownership and background refresh

### Summary

The review covered delayed provider responses, reopening forms, save/reset
operations and list refresh. F024–F026 were fixed. F027, reproduced during the
application's actual StrictMode startup, is a separate list-ownership round.
Source changes are in `ProvidersTab.tsx`; permanent regressions are in its
colocated test file and panel smoke browser tests.

The [previous round](QUALITY_REVIEW_2026-10-23.md) and
[initial comprehensive review](QUALITY_REVIEW_2026-10-22.md) are the starting points.
No dependency, server API contract or database schema was added in this round.

### Toolchain

Sources: root/UI `package.json`, `packages/ui/vitest.config.ts`,
`packages/ui/playwright.config.ts` and `packages/ui/src/main.tsx`.
pnpm 12.15.0; TypeScript 7 native + TS6 compiler API; React 19.3.1;
Vite 8.3.5; Vitest 5.0.5; Playwright 1.64.1; ESLint 10 and Prettier 3.9.10.
Vitest was checked against the npm registry. Existing happy-dom/createRoot and
V8 coverage were used. No JS race detector is configured; explicit Promise
barriers determine completion order in race tests.

### Findings

#### F024 — race — Medium — an old config response could overwrite a newer provider selection

- Location: `ProvidersTab.tsx`, `handleEdit` and every close path.
- Root cause: after awaiting config, the editor's current user intent was not
  checked. An old response could change another provider's form, reopen a closed
  form or display an obsolete error.
- Proof (before): `.temp_files/prove_F024_provider_edit.mjs`; preserved source
  in `F024-red.json` → 2 passed / 3 failed. Current config and valid error/retry
  controls passed.
- Patch: a generation per editor intent; selection, close and unmount invalidate
  the old intent. Retired successes/errors cannot write state.
- Proof (after): `.temp_files/verify_F024_provider_edit.mjs` → 5 passed;
  three consecutive `FIX VERIFIED` runs. Original proof → `PROBLEM NOT REPRODUCED`.
- Regression test: `packages/ui/src/components/ProvidersTab.test.tsx`.

#### F025 — race / ownership — Medium — an old mutation could close a newer form and lose its draft

- Location: `handleSaveEdit`, `handleResetOverride`, pending-write state and edits.
- Root cause: a completed mutation closed the open form unconditionally; one
  global `saving` flag also affected independent providers. Fields edited after
  submission could be lost. Save and Reset could overlap for the same provider.
- Proof (before): `.temp_files/prove_F025_provider_mutation.mjs`; the final
  preserved-source run produced 4 passed / 7 failed. Successful Save, valid Reset,
  rejected confirmation and retry-after-error controls passed.
- Patch: editor generation and draft revision gate closure; pending writes are
  keyed by provider. An old operation cannot clear another provider's pending
  state. Conflicting Save/Reset operations on one provider are blocked. Edits made
  after submission remain open and are identified as unsaved.
- Proof (after): `.temp_files/verify_F025_provider_mutation.mjs` → 11 passed;
  three consecutive `FIX VERIFIED` runs. Original proof → `PROBLEM NOT REPRODUCED`.
- Regression test: the same suite covers another provider, a reopened session
  for the same provider, parallel independent writes, newer drafts and Save/Reset conflicts.

#### F026 — bug — Medium — refresh removed an open form and a useful provider list

- Location: `fetchProviders` and loading/error returns.
- Root cause: every refresh replaced the whole panel with loading UI, even when
  data was already loaded; a refresh error removed the list completely.
- Proof (before): `.temp_files/prove_F026_provider_refresh.mjs` → 1 passed /
  2 failed. Initial-load error/retry remained a passing control.
- Patch: loaded cards and open forms remain visible during refresh. Failures show
  a stale-data alert and retry. Existing full-page initial loading/error behavior remains.
- Proof (after): `.temp_files/verify_F026_provider_refresh.mjs` → 3 passed;
  three consecutive `FIX VERIFIED` runs. Original proof → `PROBLEM NOT REPRODUCED`.
- Regression test: the same permanent suite covers error/retry and an unsaved
  draft for another provider during a gated refresh.

## Round 9 — provider list request ownership

### Summary

`main.tsx` mounts the application in StrictMode. The first retired effect's list
could later change the second effect's newer result. The test reproduces this
actual application lifecycle with the same StrictMode behavior.

### Findings

#### F027 — race — Medium — an old list response could overwrite the current list

- Location: `fetchProviders`, mount/cleanup effect and catch/finally.
- Root cause: no request generation guarded list state. An old success reduced
  the provider list; an old error could replace a successfully loaded screen.
- Proof (before): `.temp_files/prove_F027_provider_list.mjs` → 1 passed /
  2 failed; a normal current read was the positive control.
- Patch: await, catch and finally may update only the current list generation;
  cleanup invalidates pending requests.
- Proof (after): `.temp_files/verify_F027_provider_list.mjs` → 3 passed;
  three consecutive `FIX VERIFIED` runs. Original proof → `PROBLEM NOT REPRODUCED`.
- Regression test: `ProvidersTab.test.tsx`; explicit deferreds complete retired
  StrictMode successes/errors after the current list has loaded.

### Not reproduced (dropped)

The initial browser provider test used `/providers` instead of
`/settings/providers` and also hit a dashboard navigation timeout. That run is
not product-defect or RED evidence and is retained as `browser-invalid-initial.*`.
No timeout was increased and no retry was added. Browser runs were serialized
after host tests. The first new-image check used a generic `alert` selector that
matched inline warnings and toasts; it was narrowed to the visible stale-data
warning. Retry counting was also corrected for the two initial StrictMode reads.
These fixture changes did not modify application source or count as product
defects; `browser-invalid-alert-selector.*` retains the separate record.

### Validation

Commands, logs and fingerprints are under `.temp_files/review_20261023_round8/`.
The initial snapshot was loaded through a read-only Vite overlay for RED;
production source was not restored in the shared checkout.

| Check                                             | Result                                                                                          |
| ------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| New permanent Vitest regressions                  | 22 cases; four verifiers passed three consecutive runs each                                     |
| ProvidersTab + existing ProvidersPage controls    | 2 files, 28 passed                                                                              |
| Full uncached matrix                              | **32,062 passed, 4 inherited skips, 0 failed**; four packages                                   |
| UI package                                        | 162 files, 2,462 passed, 1 inherited skip                                                       |
| UI V8 coverage                                    | 57.83% statements / 52.73% branches / 49.79% functions / **59.19% lines**                       |
| Build / typecheck / lint                          | 4 / 6 / 6 successful tasks; all uncached                                                        |
| Frozen install / scoped format / git diff --check | Passed                                                                                          |
| Dependency audit / outdated                       | 0 advisories at every severity; outdated result {}                                              |
| Final Docker image                                | Node v26.12.1, PostgreSQL 18.6; Linux build passed                                              |
| Production auth/API/database/mobile smoke         | 13/13 passed; no browser exceptions                                                             |
| Real browser, old image                           | 4 existing controls passed; 2 provider scenarios failed at the intended old-provider assertions |
| Real browser, final image                         | **6/6 passed**; no retries/skips                                                                |
| Standard panel-smoke discovery                    | Auth setup + 6 panel tests in 3 files; new scenarios belong to the required project             |

### Boundaries

- Real paid provider accounts/OAuth connections were not tested. Browser provider
  config I/O is a controlled fixture; panel/auth run against the real gateway.
- Save/Reset locking covers same-provider writes within this panel instance,
  not server transactions/versioning across independent clients.
- UI coverage does not cover every interaction. Coverage was rerun for UI only;
  all packages were tested in the separate full matrix.
- Hosted CI, publication, production data migration and a long load test were not run.
- DFMT was unavailable; bounded native fallback was announced. No skips, timeout
  increases, retries or reduced coverage thresholds were introduced.

### Working tree

Starting revision: `eb4c27f29d4d12778621a83e49cd673cd8b62239`; hashes of the
715 initial dirty/untracked files were recorded. **713 files remained byte-identical;
2 files were deliberately edited.** No unexpected baseline change was found.
Existing ProvidersPage tests and unrelated Playwright settings were preserved
by hash. `task-only.diff` isolates this round's source changes;
`preservation.json` records the final comparison. No commit, push, database
migration or volume deletion was performed. Review app and PostgreSQL 18
fixture services were stopped; the original PostgreSQL 16 and all volumes remain.

### Next scope

Provider enable/disable and AI-model settings refresh/key changes still need
deeper tests; this report does not certify those areas completely.

Evidence directory: `.temp_files/review_20261023_round8/`. `final-receipt.json`,
`source-fingerprints.json` and `input-identity.json` associate commands with source.
Browser fixture route/alert corrections did not change application or Vitest
source; the relevant final browser and format checks were rerun.

[1440px form evidence](../.temp_files/review_20261023_round8/provider-settings-1440.png) ·
[375px form evidence](../.temp_files/review_20261023_round8/provider-settings-375.png)
