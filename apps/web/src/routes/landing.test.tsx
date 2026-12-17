// @vitest-environment jsdom
/**
 * Rendering tests for the static marketing landing page (apps/web /).
 *
 * i18n is mocked to return the key verbatim so the DOM structure, theme toggle
 * and language toggle can be verified without any network access.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";

const changeLanguageMock = vi.hoisted(() => vi.fn());

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "ja", changeLanguage: changeLanguageMock },
  }),
}));

import { LandingPage } from "./landing";

const SETTINGS_KEY = "deskspawn_settings";

function stubLocalStorage(initial: Record<string, string> = {}) {
  const data: Record<string, string> = { ...initial };
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => (key in data ? data[key] : null),
    setItem: (key: string, value: string) => {
      data[key] = String(value);
    },
    removeItem: (key: string) => {
      delete data[key];
    },
  });
  return data;
}

beforeEach(() => {
  stubLocalStorage();
  changeLanguageMock.mockReset();
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  }));
  document.documentElement.classList.remove("dark");
});

afterEach(() => {
  vi.unstubAllGlobals();
  document.documentElement.classList.remove("dark");
});

describe("LandingPage", () => {
  it("renders the nav, hero, features, requirements, CTA and footer", () => {
    render(<LandingPage />);

    expect(screen.getAllByText("DeskSpawn").length).toBeGreaterThan(0);
    expect(screen.getByText("landing.badge")).toBeTruthy();
    expect(screen.getByText("landing.hero.title1")).toBeTruthy();
    expect(screen.getByText("landing.hero.title2")).toBeTruthy();
    expect(screen.getByText("landing.hero.subtitle")).toBeTruthy();
    expect(screen.getByText("landing.features.title")).toBeTruthy();
    expect(screen.getByText("landing.requirements.title")).toBeTruthy();
    expect(screen.getByText("landing.cta.title")).toBeTruthy();
    expect(screen.getByText("landing.footer")).toBeTruthy();
    expect(screen.getByTitle("GitHub").getAttribute("target")).toBe("_blank");
    expect(
      screen.getByRole("link", { name: /landing.hero.storeButton/ }).getAttribute("href"),
    ).toBe("https://apps.microsoft.com/detail/9ntl90c2lxm1");
    expect(
      screen.getByRole("link", { name: /landing.hero.downloadButton/ }).getAttribute("href"),
    ).toBe("https://github.com/shira022/deskspawn/releases");
    expect(
      screen.getByRole("link", { name: /landing.cta.storeButton/ }).getAttribute("href"),
    ).toBe("https://apps.microsoft.com/detail/9ntl90c2lxm1");
    expect(
      screen.getByRole("link", { name: /landing.cta.downloadButton/ }).getAttribute("href"),
    ).toBe("https://github.com/shira022/deskspawn/releases");
  });

  it("does not render any browser-demo entry points", () => {
    render(<LandingPage />);

    for (const key of [
      "landing.hero.tryButton",
      "landing.hero.tryNote",
      "landing.browserSection.title",
      "landing.browserSection.warning",
      "landing.browserSection.tryButton",
      "landing.cta.tryButton",
    ]) {
      expect(screen.queryByText(key)).toBeNull();
    }
  });

  it("switches the HTML class and the saved theme when the theme button is clicked", () => {
    const data = stubLocalStorage();
    render(<LandingPage />);

    const toggle = screen.getByTitle("Switch to dark mode");
    expect(document.documentElement.classList.contains("dark")).toBe(false);

    fireEvent.click(toggle);
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(JSON.parse(data[SETTINGS_KEY]).theme).toBe("dark");

    const back = screen.getByTitle("Switch to light mode");
    fireEvent.click(back);
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    expect(JSON.parse(data[SETTINGS_KEY]).theme).toBe("light");
  });

  it("updates i18n and the saved language when the language button is clicked", () => {
    const data = stubLocalStorage();
    render(<LandingPage />);

    fireEvent.click(screen.getByRole("button", { name: /English/ }));

    expect(changeLanguageMock).toHaveBeenCalledWith("en");
    expect(data["deskspawn_language"]).toBe("en");
    expect(JSON.parse(data[SETTINGS_KEY]).language).toBe("en");
  });

  it("renders as dark initially when the saved theme is dark", () => {
    stubLocalStorage({ [SETTINGS_KEY]: JSON.stringify({ theme: "dark" }) });
    render(<LandingPage />);

    expect(screen.getByTitle("Switch to light mode")).toBeTruthy();
    expect(screen.queryByTitle("Switch to dark mode")).not.toBeTruthy();
  });
});
