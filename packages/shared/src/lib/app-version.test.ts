import { describe, it, expect, vi, afterEach } from "vitest";

const getVersionMock = vi.hoisted(() => vi.fn());
const isDesktopEnvMock = vi.hoisted(() => vi.fn<() => boolean>(() => false));

vi.mock("./platform", () => ({
  isDesktopEnv: () => isDesktopEnvMock(),
}));

vi.mock("@tauri-apps/api/app", () => ({
  getVersion: (...args: unknown[]) => getVersionMock(...args),
}));

import { getAppVersion } from "./app-version";

afterEach(() => {
  isDesktopEnvMock.mockReset();
  getVersionMock.mockReset();
  vi.unstubAllEnvs();
});

describe("getAppVersion", () => {
  it("desktop: returns the version reported by the Tauri app plugin", async () => {
    isDesktopEnvMock.mockReturnValue(true);
    getVersionMock.mockResolvedValue("2.3.4");

    await expect(getAppVersion()).resolves.toBe("2.3.4");
    expect(getVersionMock).toHaveBeenCalledTimes(1);
  });

  it("desktop: returns null when the plugin throws", async () => {
    isDesktopEnvMock.mockReturnValue(true);
    getVersionMock.mockRejectedValue(new Error("not in tauri"));

    await expect(getAppVersion()).resolves.toBeNull();
  });

  it("web: returns VITE_APP_VERSION when set", async () => {
    isDesktopEnvMock.mockReturnValue(false);
    vi.stubEnv("VITE_APP_VERSION", "1.2.3");

    await expect(getAppVersion()).resolves.toBe("1.2.3");
    expect(getVersionMock).not.toHaveBeenCalled();
  });

  it("web: returns null when VITE_APP_VERSION is empty or unset", async () => {
    isDesktopEnvMock.mockReturnValue(false);

    vi.stubEnv("VITE_APP_VERSION", "");
    await expect(getAppVersion()).resolves.toBeNull();

    vi.stubEnv("VITE_APP_VERSION", undefined);
    await expect(getAppVersion()).resolves.toBeNull();
  });
});
