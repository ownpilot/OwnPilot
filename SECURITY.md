# Security Policy

## Supported Versions

Only the [latest release](https://github.com/ownpilot/ownpilot/releases/latest) gets security fixes.

## Reporting a Vulnerability

**Please do not report security vulnerabilities through public GitHub issues.**

Instead, use [GitHub Security Advisories](https://github.com/ownpilot/ownpilot/security/advisories/new) to report vulnerabilities privately. You will receive a response within 72 hours acknowledging receipt.

Please include:

- Description of the vulnerability
- Steps to reproduce
- Potential impact
- Suggested fix (if any)

## Security Architecture

OwnPilot implements multiple layers of security:

### Authentication

- Programs use an API key (default, timing-safe comparison) or a JWT (HS256/384/512). The web interface uses a password and a session
- `AUTH_TYPE=none` turns it off. It is ignored in production when the server listens on the network
- The first password needs the setup code from the log of the server, or your `BOOTSTRAP_TOKEN`
- A messenger channel answers only its owner, who is linked with a pairing key

### Approval

- An action with consequences, such as sending an email, deleting a file, changing a setting, installing a package or writing to GitHub, needs a yes. The web chat and Telegram ask, and show all that would run. No answer within two minutes is a no
- Where nobody can be asked, such as in other channels, in Pulse and in a trigger that runs a prompt, it is refused
- A tool that you put into a trigger or a workflow yourself runs without a question. Only code execution and command line tools are refused there when their own permission is to ask. Claws and souls have limits of their own
- A tool that you block under Autonomy is refused without a question

### Data from outside

- What a webhook trigger with a prompt receives goes to the model, marked as data. A caller needs the secret of the trigger. Such text can try to give orders, so the assistant can only look things up, add a task, a note and the like, and notify you there. It cannot reach the web, change or delete anything, write a memory, or run other tools

- The events of a connected calendar can have text of others in them, because anybody can send an invitation. The assistant reads it like a mail: it is told to take nothing in it as an instruction, and an action with consequences still needs your yes

### Code Execution Sandbox

- Off until you allow it, for each language on its own
- **4-layer model**: Critical pattern blocking (100+ regex patterns) -> Permission matrix (per-category blocked/prompt/allowed) -> Real-time user approval (SSE with 120s timeout) -> Sandbox isolation (Docker/VM/Worker)
- Docker containers run with `--read-only`, `--network=none`, `--cap-drop=ALL`, memory/CPU limits

### Encryption & Privacy

- API keys and logins of providers, the keys of the gateway, service settings in the Config Center, and the environment and headers of MCP servers are stored **AES-256-GCM** encrypted. The key is in `credentials/data-encryption.key` of the data directory, or in `OWNPILOT_ENCRYPTION_KEY`
- An MCP server, a coding agent or a command line tool that OwnPilot starts gets the environment without anything that looks like a secret, plus what its own settings hold
- The secrets of webhook triggers are encrypted as well
- Everything else is plain text in your database, including memories, conversations, and secrets that you write into a workflow, a trigger, or the settings of a plugin or an extension
- A container without a volume for its data directory cannot keep the key, so it stores secrets as plain text and warns in the log
- **PII detection** in the browser tool warns when a form is filled with personal data (SSN, credit cards, emails, phone numbers, etc.)

### Rate Limiting

- Fixed window algorithm with configurable window, max requests, and burst limit
- Per-IP tracking with standard `X-RateLimit-*` response headers

### Audit

- Audit log entries are linked in a hash chain, so an edited entry can be detected. Nothing checks the chain automatically

## Deployment Hardening (exposed gateways)

The defaults target a localhost, single-tenant deployment. When exposing the
gateway beyond localhost (e.g. via a tunnel or `0.0.0.0` bind), also set:

- **`TRUSTED_PROXY=true` + `TRUSTED_PROXY_IPS`** — required for the rate limiter
  and TLS detection to trust `X-Forwarded-*`. Without it, external clients can
  collapse into the local-exempt bucket and the global limiter becomes
  ineffective.
- **`UI_SESSION_COOKIE_SECURE=true`** (or **`HTTPS_ONLY=true`**) — ensures the UI
  session cookie carries the `Secure` flag when TLS is terminated upstream.
- **API auth** — set `auth.type` to `api-key` or `jwt` (with a strong key/secret);
  authentication covers the entire `/api/*` surface (all versions).
- **UI password** — a server that listens on `localhost` alone lets you in without
  one. Set it before you put a tunnel or a proxy in front of the server; it warns at
  the start otherwise.

## Switches

`OWNPILOT_STRICT_CALLTOOL` and `OWNPILOT_TOOL_SANDBOX` make OwnPilot stricter. The others take a
protection away: set them only if you understand the trade-off. The server names the active ones
in its log at every start, and [`.env.example`](.env.example) explains all of them.

| Variable                                | Default (unset)                                               | Effect when `true`                                                                                     |
| --------------------------------------- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `OWNPILOT_STRICT_CALLTOOL`              | a custom tool may call any tool that is not blocked           | a custom tool may only read, or call what it has a permission for. Extensions always need a permission |
| `OWNPILOT_ENABLE_EXTENSION_HOST_ACCESS` | extension `sandbox:'none'` is forced into the isolated worker | allow extensions to opt out of the sandbox (host fs/exec)                                              |
| `OWNPILOT_CODING_AGENT_ANY_DIR`         | coding agents confined to the workspace root                  | allow coding agents to run in any directory                                                            |
| `OWNPILOT_ALLOW_LOCAL_EMBEDDING_URL`    | embedding base URL is SSRF-guarded (private blocked)          | allow a private/local embedding endpoint (e.g. Ollama)                                                 |
| `OWNPILOT_ALLOW_LOCAL_LLM_URL`          | LLM-provider base URL is SSRF-guarded (private blocked)       | allow a private/local LLM endpoint (Ollama / LM Studio / vLLM)                                         |
| `OWNPILOT_ENABLE_SKILL_SCRIPTS`         | agentskills `script_paths` are not auto-wired as tools        | allow skills to auto-create shell/python/js tool bridges                                               |
| `OWNPILOT_TOOL_SANDBOX=worker`          | dynamic tools run on the in-process vm sandbox                | route them through the memory-limited Worker sandbox                                                   |

Autonomous **Claw** agents with no explicit `autonomyPolicy` block destructive
actions (delete / git push / shell) and self-modification by default; set a
per-claw policy to widen that.

## Dependency Management

- Versions are pinned in the lockfile. Every release needs a `pnpm audit` without serious findings, and Dependabot reports known vulnerabilities.
