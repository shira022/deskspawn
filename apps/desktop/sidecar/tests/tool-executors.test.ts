import { describe, expect, it, vi } from "vitest";
import { applyArtifact, DESKTOP_CRUD_TEMPLATE_ERROR } from "../src/tool-executors";

describe("apply_artifact crud template (desktop sidecar)", () => {
  it("rejects the crud template with actionable desktop guidance", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(() => {
      throw new Error("security server should not be called for a rejected template");
    });

    try {
      const result = await applyArtifact({
        actions: [
          {
            type: "template",
            template: "crud",
            tableName: "task",
            columns: [{ name: "title", sqlType: "TEXT", nullable: false }],
          },
        ],
      } as any);

      expect(result.success).toBe(false);
      expect(result.filesChanged).toEqual([]);
      expect(result.shellCommandsRun).toEqual([]);
      const errors = (result.errors || []).join(" ");
      expect(errors).toContain(DESKTOP_CRUD_TEMPLATE_ERROR);
      expect(errors).toContain("web-only");
      expect(errors).toContain("src/lib/db.ts");
      expect(errors).toContain("REST resource per entity");
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
