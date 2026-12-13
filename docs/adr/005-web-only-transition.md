# ADR-005: Web-only transition (remove Tauri and sidecar, Cloudflare Pages, IndexedDB)

## Status
superseded

## Context
As of v1.0.0, the distribution and maintenance costs of the desktop app (signing, installers, platform differences) became a bottleneck for development speed. A form in which users can try it instantly from the browser was given priority, and the transition to a web version was decided.

## Decision
Temporarily remove the desktop (Tauri) and sidecar, and rebuild as a pure web app:
- Deployment target: Cloudflare Pages
- Data persistence: IndexedDB (built into the browser)
- AI: call the provider API directly from the browser

## Consequences
- It became possible to try it immediately with no installation, and distribution costs dropped sharply
- IndexedDB persistence is accessible from browser extensions and similar, which is a security concern (foreshadowing the later desktop revival)
- Desktop assets (such as the Security Server) are kept in a dormant state

## Superseded by
ADR-006 (desktop version revival)
