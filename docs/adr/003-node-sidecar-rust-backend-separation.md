# ADR-003: Separate the Node sidecar (AI only) from the Rust backend (execution and security)

## Status
accepted

## Context
We wanted to use the Vercel AI SDK for AI inference, but this is where Node.js/TypeScript excels. On the other hand, there was a design decision that security boundaries such as file operations, shell execution and API key management should be placed on the Rust side. Cramming everything into a single process would cause security verification and AI feature development to interfere with each other.

## Decision
Split the architecture into two processes:
- **Node sidecar**: responsible for AI inference (AI SDK), code generation, and launching Vite for previews. Provided as an HTTP REST API
- **Rust backend (Tauri)**: responsible for file I/O, path validation for shell execution (Security Server), keychain management of API keys, and window management

## Consequences
- AI features and security verification can evolve independently
- The sidecar is built into a single binary with `bun build --compile`, making distribution easy
- Contract management for inter-process communication (HTTP) becomes necessary
- Port management and startup ordering become more complex
