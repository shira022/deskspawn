import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, within } from "@testing-library/react";
import { SettingsDialog } from "./SettingsDialog";
import { SITE_URL, REPO_URL } from "../../lib/external-links";

const openExternalMock = vi.hoisted(() => vi.fn());
const getAppVersionMock = vi.hoisted(() => vi.fn());

vi.mock("../../lib/external-links", () => ({
  openExternal: (...args: unknown[]) => openExternalMock(...args),
  SITE_URL: "https://deskspawn.pages.dev",
  REPO_URL: "https://github.com/shira022/deskspawn",
  STORE_URL: "https://apps.microsoft.com/detail/9ntl90c2lxm1",
}));

vi.mock("../../lib/app-version", () => ({
  getAppVersion: (...args: unknown[]) => getAppVersionMock(...args),
}));

// Mock react-i18next
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => {
      const translations: Record<string, string> = {
        "settings.title": "Settings",
        "settings.description": "Customize your app settings",
        "settings.theme": "Theme",
        "settings.themeLight": "Light",
        "settings.themeDark": "Dark",
        "settings.themeSystem": "System",
        "settings.simpleMode": "Simple Mode",
        "settings.simpleModeDescription": "Simplified UI for non-engineers",
        "settings.showBranding": "Show badge",
        "settings.showBrandingDescription": "Desc",
        "settings.language": "Language",
        "settings.about": "About",
        "settings.version": "Version",
        "settings.officialSite": "Official Website",
        "settings.githubRepo": "GitHub Repository",
      };
      return translations[key] ?? key;
    },
    i18n: { changeLanguage: vi.fn() },
  }),
}));

// Mock Zustand store
const updateSettings = vi.fn();

const mockSettings = {
  theme: "system" as "light" | "dark" | "system",
  uiFontSize: 14,
  codeFontSize: 13,
  language: "ja",
  simpleMode: true,
  showBranding: true,
};

const mockStore = {
  settings: mockSettings,
  updateSettings,
};

vi.mock("../../store/useAppStore", () => ({
  useAppStore: (selector: (state: typeof mockStore) => unknown) => selector(mockStore),
}));

// Mock lucide-react icons (rendered as empty spans)
vi.mock("lucide-react", () => {
  const createIcon = (name: string) => () => <span data-testid={`icon-${name}`} />;
  return {
    Sun: createIcon("sun"),
    Moon: createIcon("moon"),
    Monitor: createIcon("monitor"),
    Globe: createIcon("globe"),
    List: createIcon("list"),
    BadgeCheck: createIcon("badge-check"),
    ChevronRight: createIcon("chevron-right"),
    Info: createIcon("info"),
  };
});

describe("SettingsDialog", () => {
  const onOpenChange = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    getAppVersionMock.mockResolvedValue("1.2.3");
    Object.assign(mockSettings, {
      theme: "system" as "light" | "dark" | "system",
      uiFontSize: 14,
      codeFontSize: 13,
      language: "ja",
      simpleMode: true,
      showBranding: true,
    });
  });

  it("renders settings dialog when open", () => {
    render(<SettingsDialog open={true} onOpenChange={onOpenChange} />);
    expect(screen.getByText("Settings")).toBeInTheDocument();
    expect(screen.getByText("Customize your app settings")).toBeInTheDocument();
  });

  it("does not render when closed", () => {
    render(<SettingsDialog open={false} onOpenChange={onOpenChange} />);
    expect(screen.queryByText("Settings")).not.toBeInTheDocument();
  });

  it("contains theme options", () => {
    render(<SettingsDialog open={true} onOpenChange={onOpenChange} />);
    expect(screen.getByText("Theme")).toBeInTheDocument();
    expect(screen.getByText("Light")).toBeInTheDocument();
    expect(screen.getByText("Dark")).toBeInTheDocument();
    expect(screen.getByText("System")).toBeInTheDocument();
  });

  it("calls updateSettings when a theme option is clicked", () => {
    render(<SettingsDialog open={true} onOpenChange={onOpenChange} />);
    fireEvent.click(screen.getByText("Light"));
    expect(updateSettings).toHaveBeenCalledWith({ theme: "light" });
  });

  it("highlights the active theme option", () => {
    mockSettings.theme = "dark";
    render(<SettingsDialog open={true} onOpenChange={onOpenChange} />);
    // The active button should have the primary class indicator
    const darkButton = screen.getByText("Dark").closest("button");
    expect(darkButton?.className).toContain("border-primary");
  });

  it("contains simple mode options", () => {
    render(<SettingsDialog open={true} onOpenChange={onOpenChange} />);
    expect(screen.getByText("Simple Mode")).toBeInTheDocument();
    const simpleModeRow = screen.getByText("Simplified UI for non-engineers").parentElement!;
    expect(within(simpleModeRow).getByText("ON")).toBeInTheDocument();
    expect(within(simpleModeRow).getByText("OFF")).toBeInTheDocument();
  });

  it("calls updateSettings when the branding OFF button is clicked", () => {
    render(<SettingsDialog open={true} onOpenChange={onOpenChange} />);
    const brandingRow = screen.getByText("Desc").parentElement!;
    fireEvent.click(within(brandingRow).getByText("OFF"));
    expect(updateSettings).toHaveBeenCalledWith({ showBranding: false });
  });

  it("contains language option", () => {
    render(<SettingsDialog open={true} onOpenChange={onOpenChange} />);
    expect(screen.getByText("Language")).toBeInTheDocument();
  });

  it("renders the About section with the version and both link buttons", async () => {
    render(<SettingsDialog open={true} onOpenChange={onOpenChange} />);

    expect(screen.getByText("About")).toBeInTheDocument();
    expect(screen.getByText("Version")).toBeInTheDocument();
    expect(await screen.findByText("1.2.3")).toBeInTheDocument();

    const siteButton = screen.getByRole("button", { name: "Official Website" });
    const repoButton = screen.getByRole("button", { name: "GitHub Repository" });
    expect(siteButton).toBeInTheDocument();
    expect(repoButton).toBeInTheDocument();

    fireEvent.click(siteButton);
    expect(openExternalMock).toHaveBeenCalledTimes(1);
    expect(openExternalMock).toHaveBeenCalledWith(SITE_URL);

    fireEvent.click(repoButton);
    expect(openExternalMock).toHaveBeenCalledTimes(2);
    expect(openExternalMock).toHaveBeenLastCalledWith(REPO_URL);
  });

  it("renders a dash when the app version is unavailable", async () => {
    getAppVersionMock.mockResolvedValue(null);
    render(<SettingsDialog open={true} onOpenChange={onOpenChange} />);
    expect(await screen.findByText("—")).toBeInTheDocument();
  });
});
