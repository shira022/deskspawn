# DeskSpawn Specification

> Current as of **v0.4.x** (desktop-first monorepo). For historical decisions,
> see [docs/adr/](./adr/).

## Product Definition

DeskSpawn is an open-source, AI-powered **app development platform**.
A user describes an app in natural language; a multi-agent AI pipeline plans,
writes, verifies, and iterates on the code; and the result is shown in a live
preview. The **desktop app is the product**; `apps/web` is the static marketing
site.

---

## 1. Architecture Overview

pnpm monorepo with three layers:

```
deskspawn/
├── apps/
│   ├── web/                       # Marketing site (static landing page, Cloudflare Pages)
│   └── desktop/                   # Tauri v2 desktop app (Windows)
│       ├── src/                   # Thin entry + platform services
│       ├── src-tauri/             # Rust backend (storage, sidecar mgmt, IPC)
│       └── sidecar/               # Node/Bun AI engine (local preview + AI proxy)
├── packages/
│   ├── shared/                    # ⭐ Shared app code (ADR-014)
│   │   └── src/                   # engine/ hooks/ lib/ store/ components/ locales/ types/
│   ├── ui/                        # Shared UI primitives
│   ├── ai-core/                   # Shared types & service interfaces
│   └── config/                    # Shared tsconfig
└── docs/
```

### Desktop app (main)

- **Shell**: Tauri v2 (Rust)
- **Frontend**: Vite + React 18 + TypeScript
- **Shared code (ADR-014)**: the desktop and web apps both import shared UI,
  chat, AI engine, storage, i18n, and types from `packages/shared/src` via
  the `@deskspawn/shared` alias (only platform-specific parts are branched
  via `isDesktopEnv()`); `apps/desktop/src` is a thin wrapper
- **AI engine**: a local **sidecar** (bundled with Bun, ADR-011) runs the
  multi-agent pipeline and proxies AI API calls (CORS fix, ADR-003)
- **Storage**: real files on disk + SQLite (ADR-007/008/009)
- **Preview**: local Vite dev server started by the sidecar on the real app
  directory (fully offline, ADR-008)

### Marketing site

- `apps/web` renders a static landing page with product, download and
  documentation links. It uses shared UI primitives and i18n only; there is no
  browser app, app execution path or browser-side storage.
- Deploy configuration lives in `wrangler.toml`, `public/_redirects` and
  `public/_headers` (ADR-022).

---

## 2. Storage

### Desktop (`~/deskspawn/`)

```
~/deskspawn/
├── apps/                 # generated apps — real files on disk
│   ├── <app-id>/
│   │   ├── src/          # editable source
│   │   └── .deskspawn/
│   │       └── chat.db   # per-app chat history (SQLite, Rust-managed)
│   └── apps.json         # app registry (JSON)
├── config/               # settings, AI provider config (keys → OS keychain)
├── templates/            # bundled app templates
└── tools/                # sidecar tooling (bun, etc.)
```

- **Hybrid management data** (ADR-009): app list/settings in JSON; per-app
  chat history in SQLite with schema v2 (ADR-013): `chat_messages`
  (`client_id TEXT UNIQUE` + `payload TEXT` holding the full message JSON),
  saved atomically via `save_chat_messages` (whole-table replace).
- **API keys**: OS keychain (Windows Credential Manager / macOS Keychain) via Rust IPC.
- **Browser app**: retired. IndexedDB/OPFS paths no longer ship; `apps/web` is
  a static marketing site.

---

## 3. Generated App Templates

### Web (both platforms)

Fixed stack for maximum generation accuracy:

| Layer | Technology |
|---|---|
| Frontend | Vite + React 18 + TypeScript |
| UI | Tailwind CSS v4 + lucide-react |
| State | Zustand |
| Persistence | IndexedDB via `src/lib/storage` (auto-generated wrapper) |
| App identity | `src/lib/app-id.ts` (injected `__DESKSPAWN_APP_ID__`) |

### Desktop full-stack (ADR-010)

Additional option: **React + Hono + bun:sqlite** with a `DATABASE_URL`
abstraction and automatic port fallback (4174 → +10).

---

## 4. Preview

| Platform | Engine | Notes |
|---|---|---|
| Desktop | local Vite via sidecar | runs on the real app directory, fully offline |

The browser preview (WebContainer) was retired with the browser app; the
marketing site has no preview.

The preview manager is a lazy Proxy singleton (`lib/preview/index.ts`) that
picks the platform implementation on first access. The shared `PreviewPanel`
branches only the platform-specific bits (badge, open-in-browser).

---

## 5. AI Pipeline

Multi-agent pipeline. Triage classifies the request (level 1–5), and
`PIPELINE_TIERS` in `engine/orchestrator.ts` maps each level to a distinct
agent composition:

| Level | Display name | Phases | Fix rounds | Dummy-data regen | Intent |
|---|---|---|---|---|---|
| L1 | Minimal | coder | 0 | no | single-shot completion |
| L2 | Basic | coder, verifier | 0 | no | verification only (no planner) |
| L3 | Standard | planner, coder, verifier | 0 | no | plan + implement + verify |
| L4 | Thorough | planner, coder, verifier, visual_qa | 1 | yes | adds visual QA |
| L5 | Maximum | planner, coder, verifier, visual_qa | 2 | yes | full + max 2 fix loops |

- **Multi-provider**: OpenAI, Anthropic, Gemini, AWS Bedrock, Azure Foundry,
  Google Cloud (Vertex AI), Ollama, LM Studio, any OpenAI-compatible endpoint
- **Manual tier override**: a compact control near the chat input offers
  `Auto` + `Minimal`–`Maximum` (default `Auto`); the UI shows only the
  friendly display names. Selecting a tier skips the triage LLM call and runs
  that composition directly. The inline status is `Auto: <name>` /
  `Manual: <name>`, and the agent composition for the hovered/focused tier is
  revealed in a tooltip.
- **Desktop proxy**: custom/self-hosted endpoints go through the sidecar
  (`/v1` proxy with `x-upstream` header) to avoid CORS failures (ADR-003)
- **Quality loop** (ADR-012, ADR-016): generated apps ship with tests; the coder agent
  runs them and fixes until green
- **Step limits & retries**: rate-limit detection with exponential backoff

---

## 6. Security

- Desktop: API keys in **OS keychain**; app data is local files; AI calls go
  through the local sidecar proxy (keys never sent to external servers
  directly)
- Browser app: retired; the marketing site stores no app data or API keys
- The static site's CSP is defined in `apps/web/public/_headers` and
  `apps/web/index.html`
- ADRs must never contain personal information (privacy rule)

---

## 7. Versioning

**Single-version policy**: root, web, desktop, sidecar, packages/*,
`tauri.conf.json`, and `Cargo.toml` share one version.
`scripts/check-versions.mjs` verifies consistency; `scripts/set-version.py`
bumps every location. 4-part versions are not allowed (Tauri updater
compatibility).
