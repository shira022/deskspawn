import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { RecipeGallery } from "./RecipeGallery";
import i18n from "../../lib/i18n";

describe("RecipeGallery", () => {
  const onPick = vi.fn();

  beforeEach(async () => {
    vi.clearAllMocks();
    await i18n.changeLanguage("ja");
  });

  it("renders a heading and eight recipe buttons in the active language", () => {
    render(<RecipeGallery onPick={onPick} />);
    expect(screen.getByText("レシピから作る")).toBeInTheDocument();
    expect(screen.getAllByRole("button")).toHaveLength(8);
    expect(screen.getByText("見積・請求書メーカー")).toBeInTheDocument();
  });

  it("does not render raw i18n keys", () => {
    const { container } = render(<RecipeGallery onPick={onPick} />);
    expect(container.textContent).not.toContain("recipes.");
  });

  it("passes the detailed prompt, not the title, when a recipe is clicked", () => {
    render(<RecipeGallery onPick={onPick} />);
    fireEvent.click(screen.getByRole("button", { name: /見積・請求書メーカー/ }));
    expect(onPick).toHaveBeenCalledTimes(1);
    const prompt = onPick.mock.calls[0][0] as string;
    expect(prompt).toContain("見積書・請求書");
    expect(prompt).not.toBe("見積・請求書メーカー");
  });

  it("switches to English translations when the language changes", async () => {
    await i18n.changeLanguage("en");
    render(<RecipeGallery onPick={onPick} />);
    expect(screen.getByText("Start from a recipe")).toBeInTheDocument();
    expect(screen.getByText("Quote & Invoice Maker")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Quote & Invoice Maker/ }));
    expect(onPick).toHaveBeenCalledTimes(1);
    expect(onPick.mock.calls[0][0]).toContain("quotes and invoices");
  });
});
