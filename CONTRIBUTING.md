# Contributing to DeskSpawn

Thank you for your interest in contributing to DeskSpawn!

## Getting Started

### Prerequisites

- **Node.js** 20+
- **pnpm** (`corepack enable` or `npm install -g pnpm`)
- **Bun** — builds the sidecar binary (`externalBin`) and runs the preview dev server
- **Rust** (MSVC toolchain) + **VS Build Tools** — only needed for the desktop app (Tauri)

> 💡 Or skip all of this: `scripts/bootstrap.ps1` (Windows) /
> `scripts/bootstrap.sh` (Linux/macOS) detect and install the toolchain for you.

### Setup

```bash
# Clone the repository
git clone https://github.com/shira022/deskspawn.git
cd deskspawn

# Install dependencies
pnpm install

# Desktop app only: build the sidecar binary (externalBin) before the Rust build
cd apps/desktop && bun scripts/build-sidecar.mjs && cd ../..
```

### Development Workflow

```bash
# Marketing site dev server (Vite) — http://localhost:5173
pnpm dev

# Desktop app (Tauri dev mode)
pnpm --filter desktop tauri dev

# TypeScript type check (web)
pnpm --filter web exec tsc -b --noEmit

# TypeScript type check (desktop)
pnpm --filter desktop exec tsc -b --noEmit

# Run unit tests
pnpm --filter web test

# Run UI component tests
pnpm --filter web test:ui

# Run Rust tests (desktop backend)
cd apps/desktop/src-tauri && cargo test

# Lint
pnpm --filter web lint

# Build for production (web)
pnpm --filter web build

# End-to-end tests
pnpm test:e2e
```

#### Building the desktop app

Building Tauri requires the **sidecar binary** and the **frontend dist** to exist
first — the Rust build script fails without them:

1. `pnpm --filter desktop build` — emits `apps/desktop/dist` (required by `frontendDist`)
2. `cd apps/desktop && bun scripts/build-sidecar.mjs` — emits
   `src-tauri/binaries/deskspawn-sidecar-<target-triple>` (required by `externalBin`)
3. `pnpm --filter desktop tauri build` — Rust build + installers
   (add `--no-bundle` for a faster build that only produces the executable)

> ⚠️ The Tauri config's `build.beforeBuildCommand` runs
> `pnpm --filter desktop build`, so the machine performing the build needs
> Node + pnpm. On a host without pnpm (e.g. a minimal Windows dev machine with only
> the Rust toolchain), build the frontend separately and pass a config override that
> blanks the command: `cargo tauri build --no-bundle --config <file containing
> {"build":{"beforeBuildCommand":""}}>` from `apps/desktop/src-tauri`.

> 💡 `scripts/bootstrap.ps1` / `scripts/bootstrap.sh` automate all of the above,
> including choosing between the pnpm and the cargo-override path.

When building the desktop app, also run `node scripts/fetch-bun.mjs` (or
`pnpm exec node scripts/fetch-bun.mjs`) before the Tauri build. It downloads the
pinned Bun runtime into `apps/desktop/src-tauri/binaries/bun-<target-triple>`,
which is bundled as `externalBin` so previews do not require a system-wide Bun
install; the step is idempotent and skips the download when already up to date.

#### E2E modes (e2e/desktop.spec.ts)

> ⚠️ **WARNING: `pnpm test:e2e` deletes real data.** The suite runs the Rust
> command `reset_app_data` in `beforeAll`/`afterAll`, which wipes the app
> registry (`apps/apps.json`), generated app dirs (`apps/app-*` incl. chat
> DBs/checkpoints), and UI settings (language/theme/…) on the machine where
> the app under test stores its data. API keys (OS keychain) and AI provider
> config are **kept**.
>
> **Dev environment only.** The command refuses to run unless the environment
> variable `DESKSPAWN_TEST_RESET=1` is set (anti-footgun). Never run the
> desktop E2E on a machine whose real DeskSpawn data matters to you. See
> `docs/user-flow-spec.md` ("Development-only reset") for details.
>
> ⚠️ **Keychain isolation.** E2E `beforeAll` refuses to run unless the app was
> launched with `DESKSPAWN_KEYCHAIN_SERVICE=com.deskspawn.e2e`. This makes
> test 02's dummy-key save land in a **separate** OS keychain service instead
> of the production `com.deskspawn` — so your real API keys are never
> overwritten. Launch the app under test with:
> ```powershell
> $env:DESKSPAWN_KEYCHAIN_SERVICE="com.deskspawn.e2e"; $env:DESKSPAWN_TEST_RESET="1"
> & "C:\path\to\deskspawn-desktop.exe"
> ```

The desktop E2E suite runs in two modes — both default to safe values, so you can run it without any API key:

| Mode | When | What it verifies |
|------|------|------------------|
| **Dummy** (default) | No env vars set | AI config flow (save → toolbar reflects model) using a fake endpoint/key. Model list fetch fails → manual-input path is exercised. |
| **Real API** | `DESKSPAWN_E2E_REAL=1` + `DESKSPAWN_API_KEY` | Real provider connection: model list from `/models`, real chat response. |

All settings are injected via environment variables (no provider/model is hardcoded):

| Variable | Default | Purpose |
|----------|---------|---------|
| `DESKSPAWN_E2E_PROVIDER` | `openai-compatible` | Provider ID (`openai-compatible`, `openai`, `anthropic`, `ollama`, `lm-studio`, `azure-foundry`, `aws-bedrock`, …) |
| `DESKSPAWN_E2E_ENDPOINT` | `http://127.0.0.1:9/v1` | Endpoint URL (openai-compatible/anthropic/azure-foundry/ollama/lm-studio) — discard port, intentionally unreachable |
| `DESKSPAWN_E2E_MODEL` | `e2e-model` | Model ID to save |
| `DESKSPAWN_E2E_REGION` | `us-east-1` | Region (aws-bedrock / gcp-vertexai) |
| `DESKSPAWN_API_KEY` | *(none)* | Real API key (real-API mode only) |
| `DESKSPAWN_E2E_REAL` | *(unset)* | Set to `1` to enable real-API verification |
| `CDP_URL` | `http://172.28.208.1:9222` | WebView2 CDP endpoint |

Real-API example:

```bash
DESKSPAWN_E2E_PROVIDER=custom \
DESKSPAWN_E2E_ENDPOINT=https://api.example.com/v1 \
DESKSPAWN_E2E_MODEL=my-model \
DESKSPAWN_API_KEY=sk-... \
DESKSPAWN_E2E_REAL=1 \
pnpm test:e2e
```

> **Never hardcode API keys in test files.** Keys are read from the environment only.

> ⚠️ **Real-API E2E is the developer's own responsibility.** It uses a real
> API key, incurs real cost, and stores the key in the **OS keychain** (same
> path as production). The developer is responsible for saving **and deleting**
> the key. Recommended guardrails:
> - Use a **rate-limited / low-quota key**, never a production key. Cap cost
>   (small model, max tokens, one generation only).
> - Keep the key out of shell history: use the gitignored `.env` file
>   (`cp .env.example .env`, then `set -a; source .env; set +a`).
> - **CI must never run real-API E2E** — dummy mode only (`DESKSPAWN_E2E_REAL` unset).
>
> **Leak-mitigation is automatic:** `playwright.config.ts` disables trace when
> `DESKSPAWN_E2E_REAL=1`, and `pnpm test:e2e:real` cleans `test-results/` and
> `playwright-report/` afterwards. Plain-text writes to `credentials.json` are
> removed (ADR-018): existing plain-text keys are auto-migrated to the OS
> keychain on read, and if the keychain is unavailable the save fails with an
> error instead of falling back to a plain-text file.
>
> Prefer `pnpm test:e2e:real` (desktop-only + cleanup) over the raw command
> above, since `pnpm test:e2e` also runs the web static-site smoke suite.

## Branch Strategy

We use a 3-branch GitFlow:

```
main        Protected. PR from develop only. Human approval required.
  ↑
develop     Open. Merge feature/fix/docs/refactor/chore PRs here.
  ↑
<type>/*    Implementation branches. Created per task.
```

### Branch Naming

| Prefix | Use Case | Example |
|--------|----------|---------|
| `feature/` | New features | `feature/export-zip` |
| `fix/` | Bug fixes | `fix/hmr-reload-race` |
| `docs/` | Documentation | `docs/api-reference` |
| `refactor/` | Code restructuring | `refactor/extract-db-layer` |
| `chore/` | Maintenance, tooling, CI | `chore/update-deps` |

### Merge Rules

| Source → Target | Authority | Conditions |
|-----------------|-----------|------------|
| `<type>/*` → `develop` | Automated | PR created, CI passes |
| `develop` → `main` | Human only | Full verification passes, human approves |

## Commit Convention

```
<type>: <description>
```

Where type ∈ {feat, fix, docs, refactor, test, chore}

Examples:
- `feat: add AI-generated app preview pane`
- `fix: resolve HMR race condition on config change`
- `docs: update README with deployment guide`

## Pull Request Process

1. Create a branch from `develop` using the naming convention above
2. Implement your changes following existing code patterns
3. Ensure all checks pass locally:
   ```bash
   pnpm --filter web exec tsc -b --noEmit
   pnpm --filter desktop exec tsc -b --noEmit
   pnpm --filter web test
   pnpm --filter web test:ui
   pnpm --filter web build
   ```
4. Push your branch and open a PR targeting `develop`
5. CI will automatically run lint, typecheck, test, and build
6. Once CI passes, the PR will be merged

## Code Style

### TypeScript / React

- Follow existing patterns in `packages/shared/src/` — shared UI, chat, AI
  provider, storage, i18n, and types live there (ADR-014)
- Use TypeScript strict mode (no `any` unless necessary)
- Components use functional style with hooks
- UI components follow shadcn/ui conventions (Tailwind CSS v4)
- Import shared code via the `@deskspawn/shared` alias (points at
  `packages/shared/src`); use relative imports *inside* `packages/shared/src`
- **UI sharing rule (ADR-014)**: both apps (web and desktop) import shared
  components from `packages/shared/src` via the `@deskspawn/shared` alias.
  Do NOT duplicate components — branch only platform-specific parts (via
  `isDesktopEnv()` and per-platform i18n keys). `apps/web/src` and
  `apps/desktop/src` hold platform entry & glue code only.

### Rust

- Follow existing patterns in `apps/desktop/src-tauri/src/`
- Run `cargo fmt` before committing
- Add tests for storage/workspace logic in the same file (as `#[cfg(test)]`)

## Repository language

Everything committed to this repository is **English**: documentation, ADRs, skills, learnings, code
comments in files you touch, commit messages and pull-request text. This keeps the project reviewable
for contributors who do not read Japanese.

Product translations are the exception: `packages/shared/src/locales/{en,ja}/common.json` holds UI
strings and stays translated. Git history is not rewritten — the rule applies to new content.

`harness-check` fails a PR that adds Japanese to repository content.

## Agent harness

- `AGENTS.md` is the single instruction file. Every coding agent reads it; do not add `CLAUDE.md`,
  `.claude/`, `.cursor/`, `.codex/` or `.github/copilot-instructions.md` (CI rejects them).
- Skills live in `.agents/skills/<name>/SKILL.md` and follow the [agentskills.io](https://agentskills.io)
  format. Allowed frontmatter keys: `name`, `description`, `license`, `compatibility`, `metadata`,
  `allowed-tools`. `name` must equal the directory name; `description` is English and says what + when.
- New or changed skills must be added to the skill index in `AGENTS.md` and pass
  `node scripts/check-skills.mjs`.
- Decisions go to `docs/adr/NNN-kebab-title.md` **and** `docs/adr/README.md` in the same PR.
- Learnings go to `learnings/YYYY-MM-DD-<topic>.md` (see `learnings/README.md` for the format).

## Security Policy

Please review [SECURITY.md](SECURITY.md) for our security policy and vulnerability reporting process.

### Code Security Rules

- No `eval()`, `new Function()`, or `innerHTML` with variable input
- API keys must never be logged or sent to unintended endpoints
- Desktop: use the OS keychain via Rust IPC for secrets. The browser app was
  retired; the web build is a static marketing site with no secret storage
- Library dependencies should be approved in PR review
- Keep the static site's CSP in `apps/web/public/_headers` and
  `apps/web/index.html` in sync
- ADRs must never contain personal information (real paths, API keys, tokens)

## License

By contributing, you agree that your contributions will be licensed under the MIT License (see [LICENSE](LICENSE)).
