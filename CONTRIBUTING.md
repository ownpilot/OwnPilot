# Contributing to OwnPilot

Thank you for your interest in contributing to OwnPilot! This document provides guidelines and instructions for contributing.

## Development Setup

See [From source](SETUP.md#from-source) in the setup guide.

## Coding Standards

### General

- **Language**: All code, comments, commit messages, and documentation must be in **English**.
- **TypeScript**: Strict mode enabled. Use proper types — avoid `any`.
- **Formatting**: Prettier — run `pnpm format` before committing.
- **Linting**: ESLint 10 flat config — run `pnpm lint` before committing.
- **Pre-commit hooks**: Husky runs ESLint and Prettier on the files of the commit. Types and tests are checked in CI.

### Key Patterns

- **API responses**: Always use `apiResponse(c, data, status?)` and `apiError(c, message, code, status)` from `packages/gateway/src/routes/helpers.ts`.
- **Error codes**: Use constants from `ERROR_CODES` in helpers.ts.
- **Logging**: Use `getLog('ModuleName')` — never use raw `console.*` in production code.
- **Error handling**: Use `Result<T, E>` pattern for functional error handling in core.
- **Repository pattern**: All database access goes through repository classes extending `BaseRepository`.
- **Service registry**: Use typed `ServiceToken` for dependency injection.
- **Barrel exports**: Each module directory has an `index.ts` re-exporting public APIs.
- **Unused variables**: Prefix with `_` (e.g., `_unusedParam`).

### File Organization

- Route files return Hono app instances.
- Tests are colocated with source files (`*.test.ts`).
- Prefer editing existing files over creating new ones.

## Testing

We use **Vitest** in all packages.

### Running Tests

```bash
pnpm test              # Run all tests
pnpm test:watch        # Watch mode
pnpm test:coverage     # Coverage reports

# Run tests for a specific package
pnpm --filter @ownpilot/gateway test
pnpm --filter @ownpilot/core test
```

### Writing Tests

- Every new feature or bug fix should include tests.
- Mock external dependencies — never call real APIs in tests.
- Clear module-level caches in `beforeEach` to avoid test pollution.
- Use `vi.mock()` with `importOriginal` when you need to preserve some exports.

## Documentation

`docs/TOOLS.md`, `docs/API_ROUTES.md` and `docs/DATABASE.md` are written from the code. After a change of a tool, a route or a table run `pnpm docs:reference`, or a test fails. The text above their lists is in `docs/intro/`.

Do not write down what the code says better: numbers of tests or pages, lists of models, prices, versions of packages.

## Pull Request Process

1. **Fork** the repository and create a feature branch from `main`.
2. **Implement** your changes following the coding standards above.
3. **Test** — ensure all existing tests pass and add new tests for your changes.
4. **Lint & Format** — run `pnpm lint` and `pnpm format:check`.
5. **TypeCheck** — run `pnpm typecheck`.
6. **Commit** with a descriptive message following the conventions below.
7. **Open a PR** against `main` with a clear description of the changes.

### CI Checks

All PRs must pass:

- Build (`pnpm build`)
- TypeCheck (`pnpm typecheck`)
- Lint (`pnpm lint`)
- Tests (`pnpm test`)
- Format Check (`pnpm format:check`)

## Commit Message Conventions

Use conventional commit prefixes:

| Prefix      | Usage                                            |
| ----------- | ------------------------------------------------ |
| `feat:`     | New feature                                      |
| `fix:`      | Bug fix                                          |
| `test:`     | Adding or updating tests                         |
| `docs:`     | Documentation changes                            |
| `chore:`    | Build, CI, dependency updates                    |
| `refactor:` | Code changes that don't fix bugs or add features |
| `style:`    | Formatting, whitespace changes                   |
| `perf:`     | Performance improvements                         |

Examples:

```
feat: Add webhook trigger support
fix: Resolve memory leak in embedding queue
test: Add unit tests for approval manager TTL
docs: Update deployment instructions for Docker
```

## Releases

For maintainers. A tag `v*` starts `.github/workflows/release.yml`, which runs all checks again, publishes the image and creates the release on GitHub.

```bash
pnpm version:minor      # or version:patch: sets the version of all packages
# In CHANGELOG.md, give the entry [Unreleased] the new version and the date
pnpm release:verify     # changelog, audit, build, types, lint, tests
pnpm release:notes      # shows the text of the release
pnpm release:tag        # creates the tag
pnpm release:publish    # pushes the branch and the tag
```

## Reporting Issues

- Use [GitHub Issues](https://github.com/ownpilot/ownpilot/issues) for bug reports and feature requests.
- For security vulnerabilities, see [SECURITY.md](SECURITY.md).

## License

By contributing to OwnPilot, you agree that your contributions will be licensed under the [MIT License](LICENSE).
