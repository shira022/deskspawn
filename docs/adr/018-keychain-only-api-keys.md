# ADR-018: API keys live only in the OS keychain (no plaintext storage)

## Status
accepted

## Context

The desktop version initially stored API keys in the OS keychain (Windows Credential Manager, etc.), and in environments where the keychain was unavailable it **fell back to plaintext** in `credentials.json` (`save_api_key_to_file`). This design had the following problems.

- Users easily misbelieve that the keys are "stored securely", while in reality the plaintext remains on disk.
- The UI's storage-location display easily diverges from the actual state, and the "file" display is not restored after startup
  (bug #172: `apiKeyStorageMethod` is not restored at startup).
- The Web version (for evaluation) is specified to store plaintext in IndexedDB, but the fact that it is stored without consent
  did not match the actual state described in the privacy/security documentation.

## Decision

1. **Delete the desktop's plaintext write path.** Delete `save_api_key_to_file()` and,
   when the keychain is unavailable, return an `Err` (a Japanese message that can be shown in the UI as-is).
   Record the `storage_method` representing the storage location always as `"keychain"`.
2. **Automatically migrate existing plaintext keys.** Save to the keychain at load time, and delete the plaintext
   only if it was **read back and verified to match**. If the migration fails, do not delete the plaintext,
   return the key (keeping the app in a usable state), and signal the remaining plaintext to the UI with `legacy_plaintext = true`.
3. **`load_api_key_info`** (`{ key, method, legacyPlaintext }`) returns the storage location and whether plaintext remains
   (there is no read-only probe such as `get_api_key_storage_method`.
   Keys are not written to logs either). Even if the key is in the keychain, if a legacy plaintext file
   remains, return `legacyPlaintext = true` and signal the remaining file to the UI (**no automatic deletion is
   performed** — the key in that file may belong to a different provider, so data loss is avoided).
   Deletion of the remaining file is invoked from an explicit user action via the new command
   `delete_legacy_plaintext_file` (idempotent). The existing `load_api_key` (key string only) is kept
   for compatibility.
4. Extract the migration and load decisions into **pure functions + closure injection**, and unit test them
   without depending on the real keychain.
5. **The Web version (for evaluation) keeps plaintext storage**, but a consent check is mandatory before saving.
   In addition, add a "this tab only (do not save)" = memory-only mode, closing the hole where a save
   failure under Tauri falls back to plaintext in IndexedDB.

## Alternatives Considered

- **Plaintext when the keychain is unavailable (keep the status quo)**: rejected because the risk of
  misbelief and remaining plaintext persists.
- **Encrypt the plaintext and save it to a file**: rejected because it requires separate key management and would be
  reinventing the wheel when the standard solution, the OS keychain, exists.
- **Forbid saving entirely when the keychain is unavailable and never retain the key**: rejected because the user
  would be unable to use the app. Adopted instead: on migration failure, "return the key but do not delete the plaintext".
- **Unconditionally delete the plaintext during migration**: rejected because deleting it before the save/read-back
  verification would lose the key. A match verification is always inserted.
- **Store in the keychain on the Web as well**: browsers cannot access the OS keychain.

## Consequences

- The desktop app **never writes plaintext** (the keychain is mandatory). State this as a requirement
  in `docs/installation.md`.
- Existing users' plaintext keys are migrated automatically on first load, and the plaintext disappears on success.
  On failure, a warning banner and a retry path are shown, and no data loss occurs.
- Even when the key is in the keychain but an old plaintext file remains, the UI
  warns about the remaining file, and it can be explicitly deleted with the "Delete plaintext file" action (no automatic deletion is performed).
- The UI's storage-location display is restored correctly after startup and reload (bug #172).
- The Web version saves plaintext (IndexedDB) only with consent, and the tab-only mode can also be selected.
