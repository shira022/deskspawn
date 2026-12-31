import { describe, it, expect } from "vitest";
import i18n from "./i18n";
import { RECIPES } from "./recipes";

const LANGUAGES = ["ja", "en"] as const;
const CATEGORIES = new Set(["business", "personal", "utility"]);

interface RecipeLocale {
  heading?: unknown;
  [key: string]: unknown;
}

function getRecipesBundle(lng: (typeof LANGUAGES)[number]): RecipeLocale {
  const bundle = i18n.getResourceBundle(lng, "translation") as {
    recipes?: RecipeLocale;
  };
  return bundle.recipes as RecipeLocale;
}

function getField(bundle: RecipeLocale, path: string): unknown {
  return path.split(".").reduce<unknown>((acc, part) => {
    if (acc && typeof acc === "object" && part in (acc as Record<string, unknown>)) {
      return (acc as Record<string, unknown>)[part];
    }
    return undefined;
  }, bundle);
}

describe("RECIPES catalog", () => {
  it("has eight unique, kebab-case ids", () => {
    expect(RECIPES).toHaveLength(8);
    const ids = RECIPES.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) {
      expect(id).toMatch(/^[a-z]+(-[a-z]+)*$/);
    }
  });

  it("uses only valid categories", () => {
    for (const recipe of RECIPES) {
      expect(CATEGORIES.has(recipe.category), recipe.id).toBe(true);
    }
  });

  it("keeps the expected order, icons and categories", () => {
    expect(RECIPES).toEqual([
      { id: "invoice-maker", icon: "FileText", category: "business" },
      { id: "inventory-tracker", icon: "Package", category: "business" },
      { id: "customer-ledger", icon: "Users", category: "business" },
      { id: "booking-manager", icon: "CalendarDays", category: "business" },
      { id: "expense-tracker", icon: "Wallet", category: "personal" },
      { id: "reading-log", icon: "BookOpen", category: "personal" },
      { id: "habit-tracker", icon: "Flame", category: "personal" },
      { id: "task-board", icon: "ListChecks", category: "utility" },
    ]);
  });

  for (const lng of LANGUAGES) {
    describe(`${lng} translations`, () => {
      it("has a non-empty heading", () => {
        const heading = getRecipesBundle(lng).heading;
        expect(typeof heading).toBe("string");
        expect((heading as string).trim().length).toBeGreaterThan(0);
      });

      it("provides title, description and a detailed prompt for every recipe", () => {
        const bundle = getRecipesBundle(lng);
        for (const { id } of RECIPES) {
          for (const field of ["title", "description", "prompt"]) {
            const value = getField(bundle, `${id}.${field}`);
            expect(typeof value, `${lng}:recipes.${id}.${field}`).toBe("string");
            expect((value as string).trim().length, `${lng}:recipes.${id}.${field}`).toBeGreaterThan(0);
          }
          const prompt = getField(bundle, `${id}.prompt`) as string;
          expect(prompt.length, `${lng}:recipes.${id}.prompt`).toBeGreaterThanOrEqual(120);
          expect(prompt, `${lng}:recipes.${id}.prompt`).not.toContain("{{");
          expect(prompt, `${lng}:recipes.${id}.prompt`).not.toContain("recipes.");
        }
      });

      it("has no orphan recipe entries", () => {
        const ids = Object.keys(getRecipesBundle(lng))
          .filter((key) => key !== "heading")
          .sort();
        expect(ids).toEqual(RECIPES.map((r) => r.id).sort());
      });
    });
  }
});
