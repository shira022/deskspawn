# 2026-12-22 — CodeQL path-injection and patching a generated app's vite config

## CodeQL `js/path-injection` accepts a `..` guard, not a character-stripping replace

- `validateAppIdLike()` (a regex test) and `id.replace(/[^a-zA-Z0-9_-]/g, '')` are **not** recognised as
  path-injection barriers by CodeQL. The alerts on the changed lines stayed high.
- The recognised guard form is `if (id.includes('..') || id.includes('/')) throw ...` evaluated right before
  the id is joined into a path (`StringOps::Includes` on a `../`-prefix match). With that guard in
  `previewDir` / `resolveAppDir`, the CodeQL check moved from 7 high alerts to "No new alerts".
- Keep the format check too: the `includes` guard is defence in depth, the regex check is the real filter.

## Patching a generated app's `vite.config.ts` safely

- A plain string/regex insert into `plugins: [` matches inside comments and strings. A commented-out old
  config above the live one silently gets the call inserted into the comment while the real array stays
  unpatched — the app then fails only at runtime (flow gate times out). Scan comment/string/regex ranges
  first and pick the first match outside them, then walk the array by bracket depth.
- Detecting the import by exact text breaks when a coder reformats quotes: the patcher prepends a second
  `import` of the same binding and Vite refuses to start. Use one tolerant pattern for both detection and
  removal, and bail out (warn, leave the file untouched) when a foreign or differently-named import of the
  same module, or a local binding of the same name, is present.
- Both export paths exclude `.deskspawn/`, so a plugin file the config imports must live at the app root,
  and the plugin must be `apply: 'serve'` so `vite build` never injects a dev-only script into production.

## Cross-origin preview harness protocol

- Do not answer a retry of the *currently running* request id with a "busy" reply: the shell accepts any
  reply with a matching id and would settle as `not-run` while the flow is still clicking. Track the
  in-flight id, answer only a *different* id with busy, and make the shell treat a busy note as non-final.
- Retrying on a fixed interval until the overall timeout is safe only if the receiver dedupes ids across
  page reloads (`sessionStorage` as well as memory).
- The parent-origin allowlist must not include the preview dev-server port band (5174..5179) — a generated
  app on one of those ports would otherwise be a trusted parent.
