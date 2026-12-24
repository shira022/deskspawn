# ADR-023: Runtime flow verification for generated apps (end-of-pipeline gate)

## Status

accepted

## Context

A generated household-budget app saved the first entry and then silently stopped working: the
second and later entries never reached the list, the total or the chart, while the UI still said
"saved" and the pipeline still reported a successful generation.

No phase in the pipeline can observe that class of bug:

- **verifier** runs static checks only — `tsc --noEmit`, missing packages, unresolved local
  imports, empty `#root`, Vite dev-server errors. All of them pass on a runtime state bug.
- **visual_qa** can take a screenshot and read the iframe's DOM text and console errors, and its
  prompt states explicitly that it cannot click or type. A screen that renders correctly is a PASS
  no matter what the buttons do.
- **Tier coverage makes it worse.** `PIPELINE_TIERS` gives `visual_qa` only to L4 and L5. A
  mid-size app like the budget example lands on L3 (`planner > coder > verifier`), which never runs
  any runtime check at all.

The foundation already exists and needs no new dependency: the preview renders in a same-origin
iframe, `tool-executors.ts` already reaches into it via `contentWindow` / `contentDocument`, and
`tryEval()` already evaluates fixed strings inside it to capture console errors. `fixRounds`
(L4 = 1, L5 = 2) already loops `visual_qa > coder > verifier`, and per-phase step limits already
bound the cost (`verifier` 15, `visual_qa` 5).

## Decision

1. **Add a `run_flow_test` tool to the shared engine.** The model supplies only a declarative
   action list — `steps[]` (`click` / `type` with a CSS selector or `text=<visible text>`, at most
   10) and `assertions[]` (`count`, `text-contains`, `sum`, `not-blank` over a selector, at most
   10). The executable script that runs inside the iframe is fixed in the application and never
   assembled from model output. Rationale: generated code is already forbidden from using `eval` / `new Function` by the
   CSP and `FORBIDDEN_TS_PATTERNS` hardening; handing the model a second eval surface would
   contradict that policy and make results nondeterministic.
2. **Run it as a pipeline gate for every tier, not only as a `visual_qa` tool.** The gate executes
   once at the end of the pipeline regardless of tier, so L1–L3 (which have no `visual_qa`) are
   covered. `visual_qa` additionally receives the tool and its step limit rises from 5 to 8, so the
   existing fix loop can act on a failed flow in the same run.
3. **Acceptance criteria come from the plan.** `planner` emits structured `acceptance` criteria
   (`steps` + `assertions`, same schema as the tool) inside its existing JSON plan, and they are
   passed to the gate through the plan context. Free-text criteria are rejected: a criterion like
   "easy to use" cannot be asserted. **No criteria means no gate**: when the tier has no planner
   (L1–L2) or the plan carries no acceptance block, the gate reports `not-run` and the summary says
   the behaviour was not verified. A blind heuristic — press "whatever looks primary" — is
   rejected because generated apps can bind destructive actions (delete, clear, reset) to ordinary
   buttons; an automated click there destroys user data and turns a missing check into a real
   incident.
4. **Deterministic execution, non-destructive failure handling.** Input values are set through the
   native value setter followed by an `input` event so React's controlled components update; after
   each action the runner waits for two animation frames plus a settle timeout before asserting;
   each assertion is retried up to three times. Only a critical FAIL (blank page, thrown error,
   assertion that never passes) triggers the fix loop — a WARN is report-only, matching the
   existing `visualQaReportsIssues` policy.
5. **Reporting becomes honest.** `PipelineResult` gains `flowVerdict`
   (`current` / `stale` / `not-run` / `failed`), mirroring the existing `qaVerdict`, and
   `summarizePipelineResult` stops claiming a successful generation when the flow test did not run
   or failed. It reports "generated — runtime behaviour not verified" instead, and ambiguous
   "1 tool error" lines are replaced with the failing check name. This ships first, as its own PR,
   because it is independent of the tool and has no behavioural risk.
6. **Out of scope for this ADR.** The unified data-layer hook for generated apps (removes a class
   of state bugs but provides no detection) is tracked as a separate issue in this repository. The
   nightly regression eval — generating an app from a fixed fixture prompt and recording the
   `run_flow_test` pass rate — is **operator-side work, not a repository issue**: ADR-015 forbids
   real provider APIs in CI, and the run costs real provider credit, so it executes as a scheduled
   job on the operator's own machine against the installed app. Nothing in this repository should
   schedule it, and CI must not gain a real-API job for it.

   **Amendment (2026-12-24, issue #292).** `steps[].action` now also accepts `select`:
   the target is a `<select>` (or an `<option>`) and `value` is the option's `value`
   attribute. For compatibility, a `click` whose selector resolves to an `<option>`
   selects that option on its owning `<select>` instead of dispatching a click. The
   validation limits, the fixed-script policy and the not-run/failed rules above are
   unchanged.

## Consequences

Improves: runtime state bugs that look correct on screen become detectable; every tier gets a
behavioural check; the pipeline stops reporting success it did not verify; no new dependency and no
new runtime for the desktop path, since the shared engine already owns the tool executors.

Worsens: each generation costs at least one extra tool call plus up to eight additional verifier
steps on L4/L5; flow assertions are timing-sensitive by nature, so a flaky result can send the
coder after a bug that does not exist (mitigated by the three-retry rule and by treating WARN as
report-only); the quality of the gate depends on the planner producing concrete criteria, which is
model-dependent.

Constrains: the gate relies on the preview being same-origin. If that ever changes (cross-origin
preview, sandboxed origin), the runner degrades to `not-run` and must report that state rather than
silently passing. Assertions target user-visible semantics (text, counts, totals), not internal
component state, so generated apps keep freedom over their own data model.

## Alternatives considered

- **Real browser automation (Playwright / WebDriver) inside the product.** Rejected: native
  dependency, does not work in the web build, and adds a second app runtime to ship.
- **Reuse the existing e2e suite.** Rejected: generated apps are user data, so there is no fixture
  for them.
- **Let the model write the test JavaScript.** Rejected on security (second eval surface in a
  product that already forbids `eval` in generated code) and on determinism.
- **Only unify the data layer and skip detection.** Rejected as a substitute: it removes one bug
  class but detects nothing, and it touches every generated app.

## References

- Related to ADR-012 (quality loop built in), ADR-010 (fullstack generated app),
  ADR-014 (shared package consolidation — the tool and its executor live in
  `packages/shared/src/engine/`).
