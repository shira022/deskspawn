# ADR-013: Full chat history persistence (schema v2 and incremental saves)

## Status
accepted

## Context
The desktop version had a problem where chat history "shows only user messages and does not display AI responses" (measured 2026-08). Investigating the DB directly showed that it was **not empty but contained only 1 user row and 0 AI responses**. There were four causes:

1. The `chat_messages` schema had only `role` + `content` (no room to store phase details of AI responses, logs, etc.)
2. A flaw in the "append only the last 1 message" approach (there was a path where appending the message on generation completion was not persisted)
3. Swallowed errors (`persistChatHistory`'s `.catch(() => {})` made save failures invisible)
4. On restore, only `{role, content}` was converted and the rest discarded (the UI already supported stepLogs/phaseOutputs, yet they were lost)

Requirements: fully persist the AI response body, phase details (phaseOutputs), step logs (stepLogs), usage (tokens/cost), checkpointId, and timestamps to SQLite, and make them restorable after restart. It must be resilient enough that if the app closes mid-generation, what was generated so far is still saved. The DB is owned by the Rust side (the frontend does not touch SQLite directly, per the ADR-009 approach).

## Decision

1. **Schema v2**: add `client_id TEXT UNIQUE` (the frontend's `msg-…` ID) + `payload TEXT` (JSON of the whole message object) to `chat_messages`. Migration from v1→v2 is automatic via column check with `PRAGMA table_info` + `ALTER TABLE` + backfill (existing rows get a client_id in the `legacy-<id>` form). Rows with a NULL payload use fallback rendering (preserving existing data)
2. **The save API replaces all rows (atomic)**: remove `append_chat_message` → add `save_chat_messages(app_id, Vec<ChatMessage>)`. Inside a transaction it runs `DELETE` + `INSERT … ON CONFLICT(app_id, client_id) DO UPDATE`. Even if the frontend sends the same `client_id` twice within the array, it does not violate the UNIQUE constraint and the last row wins (in response to 2026-08 review feedback). The duplicate append bug on edit/regenerate/truncate is resolved at the same time
3. **D2 (incremental saves)**: at generation start, save an empty assistant placeholder (`newMessageId("msg-bot")` = `msg-bot-<randomUUID>`. No collisions even with consecutive generations within the same millisecond) → incrementally upsert step logs/phase details on each `updateMessage` → finalize on completion, empty response, Abort, or error. Even if the app closes midway, what was generated so far remains. Rows whose content is still empty at restore time fall back to showing "generation was interrupted" (no empty bubbles)
4. **Error visibility**: `persistChatHistory` returns a boolean, and on failure it sets a `saveFailed` flag and shows an amber banner in the UI (no more swallowed errors)
5. **Serialize frontend saves**: a save queue prevents concurrent writes (same for the IndexedDB side). In addition, `persistChatHistory` caches the snapshot identical to the last successful save, and **skips the write itself for consecutive saves of identical content (e.g. multiple updateMessage calls in the same state)**, suppressing the wasted full-replacement cost (on save failure nothing is cached, so a retry always happens)

## Consequences
- ✅ After restart, the full chat text, phase details (4 phases), step logs, and usage are restored (proven by real-device E2E)
- ✅ Logs up to the point of interruption remain even if generation is interrupted
- ✅ Because of the payload JSON column approach, no schema change is needed for future type additions
- ⚠️ Because of full replacement, save cost grows as conversations get longer (currently within acceptable range. Can be changed to differential updates in the future)
- ⚠️ Existing v1 history keeps only the content (the original timestamps are lost on re-save)
- Related: ADR-009 (hybrid management data)

---
