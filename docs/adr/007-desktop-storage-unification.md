# ADR-007: Unify desktop local storage under ~/deskspawn

## Status
accepted

## Context
In the old implementation of the desktop version, the project save location depended on the runtime current working directory (cwd). Depending on the execution environment it resolved to a temporary drive (B: etc.), carrying the risk that user data would be saved to an unstable location. In addition, projects, settings, templates and tools were scattered, making the unit for backup and cleanup unclear.

## Decision
**Unify all local data of the desktop version under the single root `~/deskspawn/` in the home directory** (a foundational decision for the revived desktop version, taking into account the history of ADR-001 through 006).

```
~/deskspawn/
├── projects/          # Project bodies (<id>/)
├── templates/         # Templates unpacked on first launch
├── config/            # Settings JSON
├── workspace/         # Rust workspace (resolution of the B: problem)
├── tools/             # Bundled tools such as bun
└── logs/              # sidecar/Rust logs
```

Root resolution is consolidated in `engine/workspace.rs` on the Rust side, and override via environment variable (`DESKSPAWN_ROOT`) is also supported.

## Consequences
- The B: problem caused by dependence on the runtime cwd is resolved, and the save location is always stable
- Backup, cleanup and uninstall are completed within a single directory
- Dual management with the old save locations (OPFS / preview copies) is resolved
- There is no existing data to migrate, so cleanup alone suffices (the disposal decision in ADR-016)
