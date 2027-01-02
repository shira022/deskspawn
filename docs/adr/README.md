# Architecture Decision Records — Index

Every architecture-level decision in DeskSpawn is recorded here. **Read this index before a
non-trivial change**: it tells you why the code looks the way it does, and an accepted ADR outranks
your instinct. If your change contradicts an accepted ADR, stop and write a new one — do not edit
history.

Lifecycle: `proposed` → `accepted` (human) → `superseded`. One decision per file, named
`NNN-kebab-title.md`. Template: `_template.md`. Recording procedure:
`.agents/skills/decision-recorder/SKILL.md`.

## Index

| ADR | Title | Status | Read when |
|---|---|---|---|
| [001](./001-hybrid-agent-loop-template-codegen.md) | Hybrid architecture — agent loop with template-driven code generation | accepted | Touching app generation, templates or the sidecar prompt |
| [002](./002-prisma-to-sqlx.md) | Database layer moved from Prisma to sqlx | accepted | Working on Rust persistence, migrations or bundling |
| [003](./003-node-sidecar-rust-backend-separation.md) | Separate the Node sidecar (AI only) from the Rust backend (execution and security) | accepted | Adding IPC, sidecar endpoints or privilege boundaries |
| [004](./004-three-layer-security.md) | Three-layer security model and hardening | accepted | Any security-sensitive change; CSP, IPC allowlist, key handling |
| [005](./005-web-only-transition.md) | Web-only transition (remove Tauri and sidecar, Cloudflare Pages, IndexedDB) | superseded | Understanding why desktop was once removed (superseded by 006) |
| [006](./006-desktop-revival-monorepo.md) | Desktop revival — monorepo, true UI sharing, Tauri v2 with sidecar reintroduced | accepted | Repo layout, workspace structure, desktop packaging |
| [007](./007-desktop-storage-unification.md) | Unify desktop local storage under ~/deskspawn | accepted | Where desktop writes files, cleanup, migration |
| [008](./008-project-files-on-disk.md) | Project files live on disk (OPFS removed) | accepted | Project read/write paths, web vs desktop storage |
| [009](./009-hybrid-management-data.md) | Hybrid management data (JSON plus SQLite) | accepted | App registry, settings, any schema addition |
| [010](./010-fullstack-generated-app.md) | Generated apps become full-stack (Hono plus bun:sqlite) | accepted | Changing what DeskSpawn generates for users |
| [011](./011-bun-bundling.md) | Bundle and unpack the bun runtime | accepted | Runtime resolution order, installers |
| [012](./012-quality-loop.md) | Quality loop built in (test-driven generation) | accepted | Generated-app QA, preview verification |
| [013](./013-chat-persistence-v2.md) | Full chat history persistence (schema v2 and incremental saves) | accepted | Chat storage, migrations, checkpoints |
| [014](./014-shared-package-consolidation.md) | Consolidate shared code in packages/shared | accepted | Any UI, chat, AI, storage or i18n code with a web and desktop path |
| [015](./015-real-api-e2e-self-responsibility.md) | Self-responsibility policy for real-API E2E tests and leak prevention | accepted | Running E2E against a real provider |
| [016](./016-agent-tier-5-levels.md) | Five agent tiers (user-facing difficulty selector removed) | accepted | Agent UX, prompts, capability tiers |
| [017](./017-ms-store-msix-distribution.md) | Microsoft Store distribution (MSIX full package) | accepted | Release, packaging, updater behaviour |
| [018](./018-keychain-only-api-keys.md) | API keys live only in the OS keychain (no plaintext storage) | accepted | Any credential read/write path |
| [019](./019-updater-disabled-until-signing.md) | Keep the Tauri updater disabled until signing keys are available | accepted | Release pipeline, updater work |
| [020](./020-bundled-bun-runtime-setup.md) | Bundled bun implementation and first-run environment check (implements ADR-011) | accepted | First-run experience, environment checks (prerequisite list amended by ADR-026) |
| [021](./021-agent-harness-agentskills.md) | Single-source agent harness (AGENTS.md, spec-strict skills, four-layer memory) | accepted | Changing `AGENTS.md`, skills, learnings or the harness CI gate |
| [022](./022-official-site-cloudflare-pages.md) | Official website on Cloudflare Pages (GitHub Pages rejected) | accepted | Hosting, domain, deploy automation or marketing-site changes |
| [023](./023-runtime-flow-verification.md) | Runtime flow verification for generated apps (end-of-pipeline gate) | accepted | Generated-app QA, verifier/visual_qa tools, acceptance criteria |
| [024](./024-generated-app-db-inspector.md) | Database inspector for generated apps (schema, ER diagram, data) | accepted | Changing the DB panel, its Rust commands or the generated-app DB path |
| [025](./025-generated-app-real-tables.md) | Generated desktop apps use per-entity tables and append-only migrations | accepted | Changing the generated-app template, db helpers, migrations or the coder prompt |
| [026](./026-macos-development-support.md) | macOS development support without macOS distribution | proposed | macOS development, first-run environment check, CI platforms |
| [027](./027-cross-origin-preview-flow-harness.md) | Runtime flow verification across the cross-origin preview iframe (desktop) | proposed | Preview iframe, `run_flow_test` bridge, sidecar Vite plugin injection, generated-app entrypoint |
| [028](./028-review-loop-harness.md) | In-repo review loop harness (state machine, single verify pipeline) | proposed | `scripts/review-loop.mjs`, `scripts/verify.mjs`, review/fix/verify skills, `.agents/artifacts/` state |
| [029](./029-generated-app-data-protection.md) | Generated-app data protection (migration approval, DB backups, checkpoint data separation) | proposed | Generated-app DB writes, migrations, checkpoints, build/preview script validation |

## Adding a decision

1. Load `.agents/skills/decision-recorder/SKILL.md` and follow it.
2. Create `docs/adr/NNN-kebab-title.md` from `_template.md`; the number is one past the highest.
3. **Add the row to this index in the same commit** — an unindexed ADR is invisible.
4. Open the PR. Status becomes `accepted` only through human approval.

## Privacy

This repository is public. No usernames, emails, absolute paths, keys, tokens or machine identifiers
in any ADR. Use `~/...` or `<USER_HOME>/...`.
