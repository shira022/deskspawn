// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  getRightPane,
  setRightPane,
  subscribeRightPane,
  ensurePreviewPane,
} from "./pane";

describe("right pane state", () => {
  beforeEach(() => {
    setRightPane("preview");
  });

  it("defaults to preview", () => {
    expect(getRightPane()).toBe("preview");
  });

  it("updates on setRightPane('db') and notifies subscribers", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeRightPane(listener);
    try {
      setRightPane("db");
      expect(getRightPane()).toBe("db");
      expect(listener).toHaveBeenCalledTimes(1);
      expect(listener).toHaveBeenCalledWith("db");

      setRightPane("db");
      expect(listener).toHaveBeenCalledTimes(1);
    } finally {
      unsubscribe();
    }
  });

  it("stops notifying after unsubscribe", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeRightPane(listener);
    unsubscribe();
    setRightPane("db");
    expect(listener).not.toHaveBeenCalled();
  });

  it("ensurePreviewPane switches db to preview and notifies", () => {
    setRightPane("db");
    const listener = vi.fn();
    const unsubscribe = subscribeRightPane(listener);
    try {
      ensurePreviewPane();
      expect(getRightPane()).toBe("preview");
      expect(listener).toHaveBeenCalledTimes(1);
      expect(listener).toHaveBeenCalledWith("preview");

      ensurePreviewPane();
      expect(listener).toHaveBeenCalledTimes(1);
    } finally {
      unsubscribe();
    }
  });
});
