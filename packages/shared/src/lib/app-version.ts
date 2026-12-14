import { isDesktopEnv } from "./platform";

/** Resolved application version, or null when unavailable. */
export async function getAppVersion(): Promise<string | null> {
  if (isDesktopEnv()) {
    try {
      const { getVersion } = await import("@tauri-apps/api/app");
      return await getVersion();
    } catch {
      return null;
    }
  }
  const version = import.meta.env?.VITE_APP_VERSION;
  return typeof version === "string" && version.length > 0 ? version : null;
}
