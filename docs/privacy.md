---
layout: default
title: Privacy Policy
---

# DeskSpawn Privacy Policy

Last updated: 2026-10-05

DeskSpawn is an AI-powered application generation tool that runs on your own machine.
**The DeskSpawn developers do not collect, store, or sell any user data whatsoever.**
No analytics, tracking, or advertising SDKs are built in (verified against the codebase).

## 1. Situations where network transmissions occur

DeskSpawn communicates externally only for the following purposes.

| Destination | Data sent | Purpose |
|---|---|---|
| **The AI provider you configured** (OpenAI / Google / Azure / any custom endpoint, etc.) | Chat prompts, conversation history, generation instructions, and the provider's API credentials | AI inference for app generation and chat responses |
| **models.dev** | Requests containing no personally identifying information | Fetching the model list and pricing information |
| **npm registry** | Requests containing no personally identifying information | Installing dependency packages for generated apps |
| **WebContainer hosts (web version only, StackBlitz family)** | Requests containing no personally identifying information | Fetching and booting the in-browser runtime (Node.js / WASM, etc.) |
| **GitHub (shira022.github.io)** | Requests containing no personally identifying information | Update checks for the desktop version (disabled in the Microsoft Store version) |

- **Transmissions to the AI provider take place under the account and contract you configured yourself.**
  How far anything is sent to which provider is governed by each provider's privacy policy.
- If a generated app communicates externally, that is behavior on the generated artifact's side and is separate from data collection by DeskSpawn itself.
- No transmissions other than the above are made. Each destination is required for DeskSpawn's features (AI inference, model list and pricing lookup, dependency package installation, update checks, and starting the web version runtime).

## 2. Data stored locally

| Storage location | Contents |
|---|---|
| **OS keychain** (Windows Credential Manager / macOS Keychain) | AI provider API keys for the desktop version. **If the keychain is unavailable, keys are never saved to a plain-text file** (the save itself fails and the app displays that fact inside the app). Keys that older versions stored in plain text are automatically migrated to the keychain when read (if migration is impossible, the plain text is not deleted and the app shows a warning inside the app) |
| `~/deskspawn/` (local files) | Source code of the apps you created, chat history (SQLite), settings (JSON), registry |
| Web version browser (IndexedDB / OPFS / localStorage) | Language settings, UI state, AI settings, chat history, and generated app files. **Web version API keys are saved in plain text in the browser's IndexedDB only if the user consents** (you can also choose to use them in this tab only. This point is also documented in [SECURITY.md](https://github.com/shira022/deskspawn/blob/main/SECURITY.md)) |

Saving project files, chat history, and settings all stays on your device, and the DeskSpawn developers never access them. However, the content described in section 1 is passed to the destinations listed there (those fall under the destinations' privacy policies).

## 3. What is not collected or shared

- Collection of personally identifiable information (name, email address, etc.) — **none**
- Usage analysis or tracking — **none**
- Sale or provision of data to third parties — **none**
- Syncing user data to the cloud — **none** (everything is stored locally)

## 4. Security

- Desktop version API keys are stored only in the OS keychain (never in a plain-text file). If the keychain is unavailable, the UI displays that the save failed. Plain-text keys from older versions are automatically migrated to the keychain when read, and the UI warns that the plain text remains only when migration is impossible
- Chat history is stored in a local SQLite database
- Forwarding to a provider's custom endpoint is validated with defense in depth such as an allow list and URL validation (details in [SECURITY.md](https://github.com/shira022/deskspawn/blob/main/SECURITY.md))

## 5. Minors

DeskSpawn is not a service designed for minors and does not intentionally collect personal data of minors.

## 6. Changes

This policy may change, and changes will be posted on this page.

## 7. Contact

For questions, please reach out via [GitHub Issues](https://github.com/shira022/deskspawn/issues).
