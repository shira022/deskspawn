# ADR-004: Three-layer security model and hardening

## Status
accepted

## Context
Because the AI generates code, edits files and executes shell commands, it was necessary to protect the user environment from malicious instructions and improper path operations. A single defense measure was insufficient, and defense in depth was required.

## Decision
Adopt a three-layer security model:
1. **Template layer**: restrict the starting point of generation to fixed templates to prevent generation of improper structures
2. **AST guard layer**: detect dangerous patterns by parsing the syntax of generated code
3. **Freeform layer**: free-form generation must always pass through the Security Server's path validation and command allowlist

In addition, we carry out hardening such as forcing `--ignore-scripts` for dependency installation and replacing `execSync` with `execFileSync`.

## Consequences
- The risk of path traversal and improper shell execution is greatly reduced
- The trade-off between generation freedom and security can be tuned per layer
- Maintenance cost for the security verification code arises
