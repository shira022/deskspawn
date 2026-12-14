import { describe, expect, it } from "vitest";
import { legacyRedirect } from "./legacy-route";

describe("legacyRedirect", () => {
  it("redirects /app to the root", () => {
    expect(legacyRedirect("/app", "")).toBe("/");
  });

  it("redirects /app/ to the root", () => {
    expect(legacyRedirect("/app/", "")).toBe("/");
  });

  it("redirects paths under /app/ to the root", () => {
    expect(legacyRedirect("/app/x", "")).toBe("/");
  });

  it("redirects ?page=app to the root", () => {
    expect(legacyRedirect("/", "?page=app")).toBe("/");
  });

  it("ignores other page query values", () => {
    expect(legacyRedirect("/", "?page=foo")).toBeNull();
  });

  it("leaves the root untouched", () => {
    expect(legacyRedirect("/", "")).toBeNull();
  });

  it("leaves other paths untouched", () => {
    expect(legacyRedirect("/features", "")).toBeNull();
  });
});
