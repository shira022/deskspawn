import { describe, it, expect } from "vitest";
import { coderPrompt } from "./coder";

describe("coderPrompt", () => {
  it('returns a string containing "React/TypeScript"', () => {
    const result = coderPrompt();
    expect(result).toContain("React/TypeScript");
  });

  it("with planContext includes the plan text", () => {
    const plan = "This is the implementation plan content";
    const result = coderPrompt(plan);
    expect(result).toContain("Implementation Plan");
    expect(result).toContain(plan);
  });

  it("without planContext does not contain 'Implementation Plan'", () => {
    const result = coderPrompt();
    expect(result).not.toContain("Implementation Plan");
  });

  it("with planContext undefined does not contain 'Implementation Plan'", () => {
    const result = coderPrompt(undefined);
    expect(result).not.toContain("Implementation Plan");
  });

  it("with simpleMode=true contains 'Simple Mode (ON)'", () => {
    const result = coderPrompt(undefined, true);
    expect(result).toContain("Simple Mode (ON)");
  });

  it("with simpleMode=false does not contain 'Simple Mode'", () => {
    const result = coderPrompt(undefined, false);
    expect(result).not.toContain("Simple Mode");
  });

  it("with simpleMode undefined does not contain 'Simple Mode'", () => {
    const result = coderPrompt();
    expect(result).not.toContain("Simple Mode");
  });

  it("with language='ja' contains Japanese note", () => {
    const result = coderPrompt(undefined, false, "ja");
    expect(result).toContain("Respond in Japanese");
  });

  it("with language='en' contains English instruction", () => {
    const result = coderPrompt(undefined, false, "en");
    expect(result).toContain("Respond in English");
  });

  it("with language='fr' (unsupported) uses default language instruction", () => {
    const result = coderPrompt(undefined, false, "fr");
    expect(result).toContain("Respond in the user's language");
  });

  it("with language undefined uses default language instruction", () => {
    const result = coderPrompt();
    expect(result).toContain("Respond in the user's language");
  });

  it('contains "CRITICAL" sections', () => {
    const result = coderPrompt();
    expect(result).toContain("CRITICAL");
    // There are two CRITICAL sections
    const matches = result.match(/CRITICAL/g);
    expect(matches).toBeDefined();
    expect(matches!.length).toBeGreaterThanOrEqual(2);
  });

  it("contains pre-installed infrastructure files note", () => {
    const result = coderPrompt();
    expect(result).toContain("DO NOT MODIFY");
    expect(result).toContain("src/lib/storage");
  });

  it("contains dependency management rules", () => {
    const result = coderPrompt();
    expect(result).toContain("Dependency Management");
    expect(result).toContain("package.json");
  });

  it("contains Tech Stack section", () => {
    const result = coderPrompt();
    expect(result).toContain("Tech Stack");
    expect(result).toContain("Tailwind CSS v4");
    expect(result).toContain("IndexedDB");
  });

  it("combines planContext + simpleMode + language correctly", () => {
    const result = coderPrompt("Some plan", true, "ja");
    expect(result).toContain("Implementation Plan");
    expect(result).toContain("Some plan");
    expect(result).toContain("Simple Mode (ON)");
    expect(result).toContain("Respond in Japanese");
  });

  it("contains Available Tools section with apply_artifact", () => {
    const result = coderPrompt();
    expect(result).toContain("apply_artifact");
    expect(result).toContain("get_errors()");
    expect(result).toContain("read_file");
  });

  it("contains Layout & UI Rules section", () => {
    const result = coderPrompt();
    expect(result).toContain("Layout & UI Rules");
    expect(result).toContain("min-h-screen");
  });

  it("contains Workflow section", () => {
    const result = coderPrompt();
    expect(result).toContain("Workflow");
    expect(result).toContain("Loop until DONE");
  });

  it("instructs the coder to render acceptance data-testid attributes", () => {
    const result = coderPrompt();
    expect(result).toContain("data-testid");
    expect(result).toContain("same state that the form updates");
  });

  it("simple mode example shows correct patterns", () => {
    const result = coderPrompt(undefined, true);
    expect(result).toContain("plain, easy-to-understand language");
    expect(result).toContain("Added a button to save your tasks");
    expect(result).toContain("Created a TodoList component");
  });

  describe("desktop full-stack mode (ADR-010)", () => {
    function desktopPrompt(): string {
      return coderPrompt(undefined, false, undefined, true);
    }

    it("adds Desktop Full-Stack Mode section when isDesktop=true", () => {
      const result = desktopPrompt();
      expect(result).toContain("Desktop Full-Stack Mode (ON");
      expect(result).toContain("src/server.ts");
      expect(result).toContain("bun:sqlite");
    });

    it("enforces the quality loop (bun test)", () => {
      const result = desktopPrompt();
      expect(result).toContain("Quality loop is MANDATORY");
      expect(result).toContain("bun test");
      expect(result).toContain("app.request()");
    });

    it("requires a real SQLite table per entity with keys, relations and indexes", () => {
      const result = desktopPrompt();
      expect(result).toContain("each domain entity as its own SQLite table");
      expect(result).toContain("id TEXT PRIMARY KEY");
      expect(result).toContain("INTEGER PRIMARY KEY");
      expect(result).toContain("NOT NULL");
      expect(result).toContain("REFERENCES <table>(id)");
      expect(result).toContain("PRAGMA foreign_keys = ON");
      expect(result).toContain("index on every foreign key");
      expect(result).toContain("WHERE or ORDER BY");
      expect(result).toContain("ER diagram");
    });

    it("requires append-only migrations that never drop user data", () => {
      const result = desktopPrompt();
      expect(result).toContain("MIGRATIONS");
      expect(result).toContain("append a new");
      expect(result).toContain("Never edit an already-applied migration");
      expect(result).toContain("never drop user data");
    });

    it("keeps SQL in db.ts and the frontend away from raw SQL", () => {
      const result = desktopPrompt();
      expect(result).toContain("all SQL in `src/lib/db.ts`");
      expect(result).toContain("bound parameters");
      expect(result).toContain("never talks to SQLite directly");
      expect(result).toContain("never sends raw SQL");
    });

    it("requires one REST resource per entity with validation and 400/404", () => {
      const result = desktopPrompt();
      expect(result).toContain("/api/<plural>");
      expect(result).toContain("GET /:id");
      expect(result).toContain("PATCH /:id");
      expect(result).toContain("DELETE /:id");
      expect(result).toContain("Validate request bodies");
      expect(result).toContain("`400`");
      expect(result).toContain("`404`");
      expect(result).toContain("{ error }");
    });

    it("distinguishes the fixed api helper from editable app code and test setup", () => {
      const result = desktopPrompt();
      expect(result).toContain("src/lib/api.ts");
      expect(result).toContain("fixed helper — do not modify it");
      expect(result).toContain("src/lib/app-data.ts");
      expect(result).toContain("app code");
      expect(result).toContain("DATABASE_URL=:memory:");
      expect(result).toContain("src/*.test.ts");
    });

    it("no longer describes the generic collection API or IndexedDB persistence", () => {
      const result = desktopPrompt();
      expect(result).not.toContain("/api/data/:collection");
      expect(result).not.toContain("IndexedDB");
      expect(result).not.toContain("DO NOT MODIFY storage.ts");
    });

    it("keeps web IndexedDB wording in the non-desktop prompt", () => {
      const result = coderPrompt();
      expect(result).toContain("IndexedDB");
      expect(result).toContain("DO NOT MODIFY storage.ts");
    });

    it("advertises the crud template only for the web stack", () => {
      const result = coderPrompt();
      expect(result).toContain('template: "crud"');
      expect(result).toContain("web/IndexedDB stack only");
    });

    it("does not advertise the crud template on desktop and states the table/REST alternative", () => {
      const result = desktopPrompt();
      expect(result).not.toContain('template: "crud"');
      expect(result).not.toContain("to auto-generate CRUD hooks");
      expect(result).toContain('The "crud" template is NOT available for desktop apps');
      expect(result).toContain("one SQLite table per entity with append-only migrations in src/lib/db.ts");
      expect(result).toContain("one REST resource per entity under /api/<plural>");
      expect(result).toContain("ADR-025");
    });

    it("omits the desktop section when isDesktop=false/undefined", () => {
      const result = coderPrompt();
      expect(result).not.toContain("Desktop Full-Stack Mode");
    });

    it("still includes base sections alongside desktop mode", () => {
      const result = coderPrompt("Plan", false, "en", true);
      expect(result).toContain("Implementation Plan");
      expect(result).toContain("Desktop Full-Stack Mode");
      expect(result).toContain("Respond in English");
    });
  });
});
