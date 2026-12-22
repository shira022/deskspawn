# ADR-016: Five agent tiers (user-facing difficulty selector removed)

## Status
accepted

## Context

There was a feature where the user chose a "difficulty (simple / medium / complex)" when creating an app, but it was a feature on a different axis from the user's actual intent (**wanting to choose the multi/single-agent configuration stage by stage**). On top of that, the default value `medium` overrode triage's automatic judgment, which was a defect that **effectively disabled the automatic judgment**.

Meanwhile, triage classified requests into a complexity of 1–5, but the routing that mapped that output onto an agent configuration was scattered across if-chains, and the distinction between L2 and L3 was ambiguous (only L3 adds visual_qa), so although it was called five tiers, only 3–4 configurations effectively existed.

## Decision

1. **Remove the difficulty feature entirely.** No backward compatibility or migration is needed (development stage, unreleased). Delete the `DifficultyLevel` type, `AppMeta.difficulty`, the selector in the creation dialog, and the badge in AppSwitcher.
2. Add a single table `PIPELINE_TIERS` to `orchestrator.ts` and consolidate the level→configuration mapping in **one place**. `runWithTriage` only looks up the table.

   | Level | Display name | phases | fixRounds | dummyDataRegen |
   |---|---|---|---|---|
   | L1 | Minimal | coder | 0 | false |
   | L2 | Basic | coder, verifier | 0 | false |
   | L3 | Standard | planner, coder, verifier | 0 | false |
   | L4 | Solid | planner, coder, verifier, visual_qa | 1 | true |
   | L5 | Maximum | planner, coder, verifier, visual_qa | 2 | true |

   The fix loop is triggered from the output of `visual_qa`, so `fixRounds` is 0 for L1–L3, which do not include `visual_qa` (the earlier description of L3 as "verify and fix once" contradicted the facts, so it has been corrected).
   All five tiers have distinct `(phases, fixRounds, dummyDataRegen)` tuples.
3. Abolish the hardcoded `MAX_FIX_ROUNDS = 2` and reference the table's `fixRounds` instead. Dummy-data regeneration is controlled not by the magic value `maxFixRounds >= 2` but by the table's `dummyDataRegen` flag (true for L4/L5).
4. Do not change the meaning of triage's judgment logic, prompt, or level definitions (only the routing changes).
5. Add a manual tier selector "Auto + Minimal–Maximum" near the chat input. The default is Auto. When manually selected, skip triage's LLM judgment and apply immediately (cost reduction). The UI does not expose technical terms (L1–L5, coder/planner/verifier) and shows only the display names (Auto / Minimal / Basic / Standard / Solid / Maximum). The agent configuration is shown only in the tooltip on hover/focus. Internally the level number (1–5) is retained, and the display names are mapped via i18n.
6. Keep the most recent triage result (`{ level, source: "auto" | "manual", reason? }`) in the store, and visualize it in a single line near the selector using display names, such as "Auto-detected: Standard" or "Manual: Standard".

## Alternatives Considered

- **Keep difficulty as a hint for triage**: rejected because the default `medium` is a breeding ground for the defect of overriding automatic judgment, and it is on a different axis from user intent.
- **Preserve backward compatibility via a difficulty→tier mapping**: rejected because nothing has been released and there are no migration targets, so it only introduces unnecessary complexity.
- **Leave the if-chains of `runPipeline` / `runPipelineForLevel` scattered in various places**: rejected because configuration branching is dispersed and the meaning of triage keeps diverging from the actual configuration. Unify into a table lookup.
- **Add tier selection to AppSettings (config.json persistence)**: rejected because desktop settings go through structs on the Rust side and cannot be naturally persisted without changing Rust. Hold it in the store (non-persistent) for now and accept the behavior of returning to Auto by default. Do not create a new persistence layer.
- **Show the scale in a large panel/modal**: rejected because it is excessive and contrary to the existing UX. Keep it to a one-line display near the selector.

## Consequences

- Users can leave it on Auto and entrust it to triage, or explicitly choose L1–L5 by display name (Minimal–Maximum).
- With the default Auto, the difficulty-based override disappears and triage's automatic judgment works correctly.
- Each of the five tiers has a distinct agent configuration, making the level↔configuration mapping self-evident in the code.
- Manual selection skips one triage call, slightly reducing latency and cost.
- Tier selection is retained only within the session and returns to Auto after a restart (if persistence becomes necessary, it will be handled in a separate ADR).
- The existing difficulty-related tests were deleted and replaced with tests for the five-tier mapping, the manual override, and the level dependence of fixRounds/dummyDataRegen.
