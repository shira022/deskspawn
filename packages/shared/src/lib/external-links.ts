import { isDesktopEnv } from "./platform";

export const REPO_URL = "https://github.com/shira022/deskspawn";
export const SITE_URL = "https://deskspawn.pages.dev";
export const STORE_URL = "https://apps.microsoft.com/detail/9ntl90c2lxm1";

/**
 * Open a URL outside the app.
 * Desktop: the Tauri shell plugin (requires the `shell:allow-open` capability).
 * Web: a new tab with `noopener,noreferrer`.
 * Never throws — a blocked popup or a missing plugin must not break the UI.
 */
export async function openExternal(url: string): Promise<void> {
  if (isDesktopEnv() && (await openInShell(url))) return;
  if (typeof window !== "undefined") {
    window.open(url, "_blank", "noopener,noreferrer");
  }
}

async function openInShell(url: string): Promise<boolean> {
  try {
    const { open } = await import("@tauri-apps/plugin-shell");
    await open(url);
    return true;
  } catch {
    return false;
  }
}
