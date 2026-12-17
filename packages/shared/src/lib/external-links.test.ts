import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const openMock = vi.hoisted(() => vi.fn());
const isDesktopEnvMock = vi.hoisted(() => vi.fn<() => boolean>(() => false));

vi.mock("./platform", () => ({
  isDesktopEnv: () => isDesktopEnvMock(),
}));

vi.mock("@tauri-apps/plugin-shell", () => ({
  open: (...args: unknown[]) => openMock(...args),
}));

import { openExternal, REPO_URL, SITE_URL, STORE_URL } from "./external-links";

const windowOpen = vi.fn();

beforeEach(() => {
  openMock.mockReset();
  isDesktopEnvMock.mockReset();
  isDesktopEnvMock.mockReturnValue(false);
  windowOpen.mockReset();
  vi.stubGlobal("window", { open: windowOpen });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("openExternal", () => {
  it("exposes the external URLs", () => {
    expect(REPO_URL).toBe("https://github.com/shira022/deskspawn");
    expect(SITE_URL).toBe("https://deskspawn.pages.dev");
    expect(STORE_URL).toBe("https://apps.microsoft.com/detail/9ntl90c2lxm1");
  });

  it("desktop: opens the URL through the Tauri shell plugin", async () => {
    isDesktopEnvMock.mockReturnValue(true);
    openMock.mockResolvedValue(undefined);

    await openExternal(SITE_URL);

    expect(openMock).toHaveBeenCalledTimes(1);
    expect(openMock).toHaveBeenCalledWith(SITE_URL);
    expect(windowOpen).not.toHaveBeenCalled();
  });

  it("desktop: falls back to window.open when the plugin fails", async () => {
    isDesktopEnvMock.mockReturnValue(true);
    openMock.mockRejectedValue(new Error("plugin unavailable"));

    await openExternal(REPO_URL);

    expect(openMock).toHaveBeenCalledWith(REPO_URL);
    expect(windowOpen).toHaveBeenCalledWith(
      REPO_URL,
      "_blank",
      "noopener,noreferrer",
    );
  });

  it("web: goes straight to window.open", async () => {
    await openExternal(SITE_URL);

    expect(openMock).not.toHaveBeenCalled();
    expect(windowOpen).toHaveBeenCalledWith(
      SITE_URL,
      "_blank",
      "noopener,noreferrer",
    );
  });

  it("does not throw when there is no window at all", async () => {
    vi.stubGlobal("window", undefined);

    await expect(openExternal(SITE_URL)).resolves.toBeUndefined();
  });
});
