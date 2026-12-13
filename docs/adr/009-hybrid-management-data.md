# ADR-009: Hybrid management data (JSON plus SQLite)

## Status
accepted

## Context
We considered the storage format for the desktop version's management data (project list, settings, chat history). The web version saved everything in IndexedDB, but the desktop version assumes real files (ADR-008), so a unified storage format was needed. Chat history grows in volume, and a single JSON file raises read/write cost and corruption risk.

## Decision
**Save management data in a hybrid form** according to purpose.

| Data | Format | Location |
|---|---|---|
| Project list | JSON | `~/deskspawn/projects/projects.json` |
| App settings | JSON | `~/deskspawn/config/config.json` |
| Chat history | **SQLite** (per project) | `~/deskspawn/projects/<id>/.deskspawn/chat.db` |

- The chat DB is managed by Rust (`engine/storage.rs`, sqlx + SQLite, WAL mode)
- The front end calls `get_chat_history` / `append_chat_message` via Rust IPC
- API keys are unchanged and stored in the OS keychain (Windows Credential Manager)

## Consequences
- Adding to and fetching chat history is made efficient by SQL's strengths (indexes, incremental INSERT)
- The DB for each project is self-contained, so deletion is just removing the directory
- The list and settings are human-readable JSON, making backup and manual editing easy
- A DB management layer is added on the Rust side, clarifying the responsibility of `engine/storage.rs`
