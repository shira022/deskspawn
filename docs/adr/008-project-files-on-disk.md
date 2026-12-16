# ADR-008: Project files live on disk (OPFS removed)

## Status
accepted

## Context
The web version saved project files in the browser's built-in OPFS (Origin Private File System) and IndexedDB. The desktop version initially followed this as well, with the front-end edit data in OPFS and the AI's working data in a preview copy, so **the body of the same project was duplicated**. The front end sent all files to the sidecar every time a preview was displayed, which caused sync drift and missing files (such as bun install failing when package.json had not been created).

## Decision
In the desktop version, **consolidate the project body into real files on disk**.

- Save location: `~/deskspawn/projects/<projectId>/` (ADR-007)
- **Both** user edits (front-end UI) and AI edits (sidecar) **reference the same directory**
- File reads and writes go through Rust IPC (with the extension allowlist and path traversal defenses of `engine/security.rs` applied)
- Preview launches vite directly in the body directory (preview copies removed)
- The web version keeps OPFS (branching per platform)

## Consequences
- Dual management and sync problems are fundamentally resolved. Files can be checked directly in Explorer
- The security boundary is consolidated on the Rust side, reducing risks such as path traversal
- Checkpoints, screenshots and similar are self-contained under `.deskspawn/` inside the body directory
- Because the storage layer branches between web and desktop, it is switched transparently by adapters (storage.ts / storage-desktop.ts)
