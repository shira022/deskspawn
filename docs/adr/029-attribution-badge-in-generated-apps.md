# ADR-029: Attribution badge in generated apps

## Status

proposed

## Context

DeskSpawn's shareable artifact is the exported app (a `.deskspawn.zip` archive) and, more importantly,
the running app that users share with others. A small, fixed attribution link gives those who receive
a generated app a path back to the official site, forming the growth loop without accounts, analytics
or runtime dependencies in the generated code. The badge must be resilient to AI-driven edits: the
agent iterates mostly on `src/`, so chrome injected into `src/App.tsx` would be easy to overwrite.
Users also need a way to opt out, and exported archives should carry machine-readable provenance about
which tool produced them. No tracking, telemetry or network calls are involved — the badge is a plain
anchor that opens the official site on click.

## Decision

1. Generate a static attribution anchor in the template's `index.html` with the stable id
   `deskspawn-badge`, labelled `Made with DeskSpawn`, linking to the official site and opening
   externally (`target="_blank"`, `rel="noopener noreferrer"`). It is on by default for both web
   and desktop templates.
2. Add a `showBranding` setting (default `true`) with an ON/OFF control in Settings. The setting is
   resolved when a new app is created via `getTemplateFiles`, so it applies only to newly created
   apps and is not retroactive. Stored settings merge with the default, so no migration is needed.
3. Write provenance into `deskspawn.json` on export: `generator: "DeskSpawn"` and
   `generatorVersion` (the resolved app version, or `null` when unavailable). Import reads only
   `meta.name`, so archives produced before this change remain backward compatible with no extra
   validation.

## Consequences

- The badge survives AI edits because it lives in `index.html` rather than `src/`, and
  `id="deskspawn-badge"` gives tooling a stable hook.
- Existing apps keep their current `index.html`; changing the setting never rewrites them.
- Users who dislike the badge can turn it off for future apps from Settings.
- The badge adds a visible link in preview screenshots used by the verify pipeline, which is a
  deliberate trade-off against a completely clean preview.
- No telemetry or background network requests are added to generated apps.
