# OwnPilot quality review — 2026-10-22

## Outcome and scope

The review covers the four workspace packages, their dependency graph, build and
test orchestration, deployment configuration, and the panel. Manual investigation
concentrated on provider fallback/streaming, conversation memory and compaction,
PostgreSQL connection configuration, and desktop/mobile panel behavior. The full
existing test suite was run across all four packages. This is not a claim that
every source line or every external integration has been independently audited.

The starting checkout already contained **667 changed or untracked paths**. Its
status, binary staged/unstaged patches and SHA256 fingerprints were saved before
product changes. The comparison found **654 baseline files byte-for-byte
unchanged**, **13 baseline files deliberately edited for this task**, and **no
unexpected baseline changes**. Other task changes were to initially clean or new
files. No commit, push, publication, or migration of the existing user database
was performed.

Evidence and complete logs are retained under
`.temp_files/review_20261022/`; the executable focused verifier is
`.temp_files/verify_ownpilot_review.mjs`.

## Architecture and review coverage

The initial code-health inventory scanned 2,225 source/test files, including
833 test files. Inventory counts and test-runner discovery are different metrics;
the authoritative executed counts appear below.

| Package | Production files at baseline | Responsibility                                                                 | Verification in this review                                                                             |
| ------- | ---------------------------: | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------- |
| core    |                          272 | Agent loop, provider adapters, tools, memory, plugins, events, sandbox, crypto | Full package tests; focused fallback, memory, crypto and worker regressions                             |
| gateway |                          592 | HTTP/WebSocket, sessions, database, channels, automation, MCP/ACP              | Full package tests; real PostgreSQL schema/readiness; focused compaction/config/ACP tests               |
| ui      |                          508 | React panel, chat, provider settings, workflows, personal data                 | Full package tests; real desktop/mobile browser checks; permanent Playwright smoke suite                |
| cli     |                           20 | Startup, configuration, workspace and ACP commands                             | Full package tests, build and type checking; built CLI version/help smoke; ACP SDK lifecycle adaptation |

Modules outside the manual deep-review areas were exercised by their existing
tests and workspace checks; that does not establish independent security or live
third-party certification for those modules.

## Confirmed defects and changes

All bug groups below had failing assertions or real-browser observations before
their repair. Passing controls were retained. The changes also include requested
visual improvements and compatibility migrations, which are distinguished from
confirmed defects.

| ID   | Severity / kind                 | Before                                                                                                                                                                   | Repair and regression evidence                                                                                                                                                                        |
| ---- | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| F001 | High / history loss             | Manual compaction summarized the token-windowed view, permanently omitting older stored messages                                                                         | Read the actual stored history; `agent-context.test.ts`, `context-red.log` / `context-green.log`                                                                                                      |
| F002 | High / protocol validity        | The recent-message cut could retain a tool result without its assistant tool call                                                                                        | Rewind to a user-turn boundary and mirror the aligned retained count; same context suite                                                                                                              |
| F003 | Medium / context quality        | Tool arguments/results disappeared from summarization input                                                                                                              | Serialize text parts, tool names/arguments and results into the summary input; same suite                                                                                                             |
| F004 | High / race                     | Replacing a conversation with the same number of messages while a summary was pending let stale work overwrite the replacement                                           | Compare message identities and cached agent identity after the await; barrier-controlled regression in the context suite                                                                              |
| F005 | High / provider isolation       | Different OpenAI-compatible endpoints shared a circuit because it was keyed by protocol type                                                                             | Key circuits by provider instance; `fallback.test.ts`, `fallback-red.log` / `fallback-credentials-green.log`                                                                                          |
| F006 | High / streaming                | An upstream generator throwing after partial output replayed another provider's answer                                                                                   | Carry emission state into exception handling and return an interruption error; fallback suite                                                                                                         |
| F007 | Medium / streaming              | An exception after a completion chunk could incorrectly retry a completed answer                                                                                         | Preserve completed-stream success; fallback suite                                                                                                                                                     |
| F008 | Medium / request handling       | Non-retryable request validation failures still advanced through providers                                                                                               | Stop invalid requests; retain failover for endpoint-specific credential/configuration failures; fallback suite                                                                                        |
| F009 | Medium / diagnostics            | Filtering unready providers made the active-provider index point at the wrong original provider                                                                          | Retain the original provider index; fallback suite                                                                                                                                                    |
| F010 | High / context budgeting        | A large user turn plus tools, multiple recent tool results, or small budgets could exceed the configured text budget despite per-result caps                             | Share available text capacity across the retained turn while preserving call/result identities and stored history; `memory.test.ts`, `memory-budget-red.log` / `memory-budget-green.log`              |
| F011 | High / availability             | A valid production `DATABASE_URL` was rejected unless a duplicate password variable was supplied                                                                         | Derive the effective connection configuration from the actual URL; `db/adapters/types.test.ts`, `database-config-red.log` / `database-config-green.log`                                               |
| F012 | Medium / configuration boundary | The production default-password check inspected a shadowed environment value instead of the URL's actual password                                                        | Check the effective decoded password; same database configuration suite                                                                                                                               |
| F013 | Medium / connection handling    | Reserved characters in separately supplied credentials/database names produced invalid URLs; URL-derived diagnostic fields and default port were wrong                   | Encode connection components, parse effective fields, reject invalid/non-PostgreSQL URLs without echoing secrets; same suite                                                                          |
| F014 | Medium / readability            | Muted text contrast was 2.18–3.75 on the measured panel surfaces                                                                                                         | Updated light/dark tokens measure 5.18–8.92 on the same six surfaces; unchanged `prove_panel_contrast.mjs`                                                                                            |
| F015 | Medium / stale state            | A failed dashboard refresh silently retained data without exposing the failure                                                                                           | Keep useful data and display an alert/retry; `DashboardPage.test.tsx`, `dashboard-red.log` / `dashboard-green.log`                                                                                    |
| F016 | Medium / mobile usability       | Chat header actions were outside the mobile viewport even though document-level horizontal overflow was hidden                                                           | Wrap header/control groups and bound the model label; real 375px browser before/after checks and `e2e/dashboard.spec.ts`                                                                              |
| F017 | Low / panel state               | Blank provider/model selections displayed an empty `/` label; the Timeline class was a literal template string, and sidebar search displayed literal Unicode escape text | Clear selection guidance, actual dynamic toggle styling/state, and a real ellipsis; chat unit and browser regressions                                                                                 |
| F018 | High / build reliability        | Turbo omitted Vite config, HTML, public assets and the secondary TypeScript config from UI build inputs                                                                  | Include those inputs, the shared version manifest and relevant env/config files; `scripts/check-task-inputs.mjs` checks Turbo's resolved inputs and now runs before the normal workspace test command |
| F019 | Medium / test infrastructure    | Independent coverage processes cleaned the same workspace-level Vitest 5 module cache, producing `ENOTEMPTY`                                                             | Give each package an explicit `fsModuleCachePath`; retain the actual failure excerpt in `infrastructure-red-observations.txt` and rerun coverage                                                      |

Additional requested usability improvements: semantic dashboard tabs with arrow,
Home and End navigation; mobile tab scrolling; refresh labels/state; a clearer
overview header; balanced metric cards; theme-aware focus offsets. Contrast
measurements above apply to the specified muted-text tokens, not to every
foreground/background combination in the entire application.

A bounded local HTTP fixture also exercised the actual compiled OpenAI adapter: healthy primary control, primary HTTP 401, successful backup with separate credentials and the backup model, then an open primary circuit skipped on the next call. This verifies the local wire contract; it is not a paid-provider availability test. Results are in `provider-wire.json`.

## Dependency and runtime migration

The npm registry was queried for all 103 direct/override/tooling package names
considered by the migration. The final `pnpm outdated -r --format json` result was
`{}`. Representative resulting versions:

| Component                                     | Version      |
| --------------------------------------------- | ------------ |
| Docker Node runtime                           | 26.12.1      |
| pnpm                                          | 12.15.0      |
| TypeScript native compiler                    | 7.0.2        |
| TypeScript compiler API compatibility package | 6.0.2        |
| Vitest / V8 coverage provider                 | 5.0.5        |
| Vite                                          | 8.3.5        |
| React / React DOM                             | 19.3.1       |
| React Router                                  | 8.5.0        |
| Hono                                          | 4.13.13      |
| MCP SDK                                       | 1.32.1       |
| ACP SDK                                       | 2.0.1        |
| Playwright                                    | 1.64.1       |
| ESLint                                        | 10.13.0      |
| Tailwind CSS                                  | 4.3.3        |
| PostgreSQL / pgvector in the new preset       | 18.6 / 0.8.7 |

Compatibility work includes the ACP SDK's typed app/request/notification API,
Archiver 8's `ZipArchive` constructor, Node typed-array/WebCrypto declarations,
worker error normalization, and retained ISC-licensed brand glyphs removed from
Lucide's exports.

TypeScript 7 does not provide the compiler API expected by ESLint and some test
tooling. The repository follows Microsoft's documented side-by-side arrangement:
native TypeScript 7 supplies `tsc`, while the official TypeScript 6 package supplies
the compiler API. Workbox's Babel 7 dependency stays on the latest compatible 7.x
branch; forcing Babel 8 into that branch was reproduced as a service-worker build
failure. CommonJS consumers retain their compatible Nanoid 3 branch.

pnpm 12 settings moved from `package.json#pnpm` into `pnpm-workspace.yaml`.
Dependency build permissions are explicit. Its general release-age policy remains
enabled; only 24 exact, registry-verified releases required by this migration have
age exceptions. Browser authentication state is now ignored by Git. Docker build
context excludes audit/runtime scratch directories.

Official migration references:

- [TypeScript 7 and compiler API compatibility](https://devblogs.microsoft.com/typescript/announcing-typescript-7-0/)
- [Vitest 5 migration](https://vitest.dev/guide/migration/)
- [Vite migration](https://vite.dev/guide/migration.html)
- [pnpm migration](https://github.com/pnpm/pnpm.io/blob/main/docs/migration.md)
- [ACP SDK migration](https://github.com/agentclientprotocol/typescript-sdk/blob/main/MIGRATION_0.26_0.27.md)
- [Slack SDK migration](https://docs.slack.dev/tools/node-slack-sdk/migration/)

## Verification results

| Check                                              | Observed result                                                                                                                                                       |
| -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm install --frozen-lockfile`                   | Passed with pnpm 12                                                                                                                                                   |
| `pnpm run release:check`                           | Passed                                                                                                                                                                |
| `pnpm run build --force`                           | Four tasks passed, zero cached                                                                                                                                        |
| `pnpm run typecheck --force`                       | Six tasks passed, zero cached                                                                                                                                         |
| `pnpm run lint --force`                            | Six tasks passed, zero cached                                                                                                                                         |
| `pnpm run test --force`                            | **32,023 passed, 4 skipped, 0 failed**; all four packages ran                                                                                                         |
| `pnpm run test:coverage --force -- --maxWorkers=2` | All eight tasks passed uncached; existing coverage thresholds retained                                                                                                |
| `pnpm run format:check`                            | All matched files use Prettier style                                                                                                                                  |
| `pnpm audit --json`                                | **0 info / low / moderate / high / critical**                                                                                                                         |
| `pnpm outdated -r --format json`                   | `{}`                                                                                                                                                                  |
| Focused verifier                                   | Five groups repeated three consecutive times; all passed                                                                                                              |
| Permanent Playwright panel smoke                   | 3/3 passed, including auth setup                                                                                                                                      |
| Additional real-browser review                     | 12/12 desktop/mobile checks; no browser exceptions or API failures                                                                                                    |
| PostgreSQL 18 migration smoke                      | All 14 critical tables present; repeat initialization passed                                                                                                          |
| Linux Docker build                                 | Node 26.12.1 image built successfully                                                                                                                                 |
| Built CLI smoke                                    | `--version` returns 0.8.3; `--help` exposes the OwnPilot command                                                                                                      |
| Production-container browser/API review            | 13 checks passed: protected panel login/logout, unauthorized access and Origin rejection, task write/read/delete on PostgreSQL 18, mobile tabs; no browser exceptions |

The changes add 29 Vitest cases and two permanent browser smoke cases. Existing
passing controls and inherited skips were retained.

| Package | Statements | Branches | Functions |  Lines |
| ------- | ---------: | -------: | --------: | -----: |
| core    |     93.01% |   86.76% |    92.60% | 93.97% |
| gateway |     87.46% |   79.30% |    88.13% | 88.39% |
| ui      |     57.38% |   52.44% |    49.49% | 58.72% |
| cli     |     88.10% |   71.76% |    89.69% | 90.28% |

UI coverage is substantially below core/gateway coverage. Passing tests therefore
must not be read as exhaustive verification of all panel interactions.

Final machine-readable check results, full output and source fingerprints are in
`final-checks.json`, `*-verified.log`, `source-fingerprints.json` and
`preservation.json` under the evidence directory. `production-review.json` records
the production API/browser checks, and screenshots include
`production-dashboard-desktop.png` and `production-dashboard-mobile.png`.

The initial uncached run had seven gateway timeouts. Those four affected files
passed 248 tests in a focused run. A later high-parallelism run produced native Node
OOM errors while starting workers, rather than assertion failures. Worker pools are
now bounded to at most four per package and to the available CPU count; the full
matrix above then passed. No timeout increase, retry policy, reduced coverage gate,
or additional test skip was used to obtain that pass.

The four inherited skips remain visible: source-mode WorkerSandbox isolation
checks whose sibling JavaScript build guard is false under the TypeScript runner,
and a happy-dom/React voice-append test. Built-dist worker integration tests did run.
These skips are not being counted as successful execution.

## PostgreSQL 18 adoption without overwriting current data

`docker-compose.db.latest.yml` provides a separate PostgreSQL 18/pgvector volume
and loopback port 25433. Fresh schema creation and repeat initialization were
tested on that preset. The existing PostgreSQL 16 container, volume and user
database were preserved. Existing data was **not** automatically upgraded or
switched over.

For a fresh database:

```sh
docker compose -p ownpilot-latest -f docker-compose.db.latest.yml up -d --wait
```

Point the gateway at port 25433, or the configured `POSTGRES_LATEST_PORT`, and set
deployment-specific credentials. An existing installation should take a verified
logical backup, restore it into a separate PostgreSQL 18 database, validate it, and
only then change its connection settings. Do not attach a PostgreSQL 16 data
directory directly to the PostgreSQL 18 image. The two compose files deliberately
use separate volumes and the appropriate version-specific data mount layout.
The explicit project name also isolates the new preset when an existing
`COMPOSE_PROJECT_NAME` environment variable is set; this was verified through the
resolved Compose configuration.

## CI and remaining boundaries

CI now defines Node 22/24/26 compatibility jobs, Node 26 release/Windows jobs, and
a required panel smoke job with PostgreSQL 18 and a real gateway. Node-specific
cache keys prevent matrix collisions. Hosted GitHub Actions has not run these
changes in this session; local/container results are separate evidence.

Not certified by this review:

- Real paid-provider completion matrices, OAuth accounts and third-party channels
  without corresponding test credentials. The isolated harness deliberately did
  not inherit actual provider keys.
- Existing production data migration, deployment, load soak, and long-running
  agent/IoT behavior on real external services.
- Absolute token accuracy for every model: the current estimator remains an
  approximation. Indivisible image/tool-argument metadata is preserved instead of
  corrupting JSON to satisfy a text budget; compaction is still required if that
  metadata alone exceeds the budget.
- A universal assertion that the entire application has zero defects or that a
  zero-advisory dependency graph proves every application security boundary safe.

These are explicit evidence boundaries, not additional confirmed vulnerabilities.
