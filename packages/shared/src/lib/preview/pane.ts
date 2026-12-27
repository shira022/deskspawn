/**
 * Right-pane state shared between the layout and the browser engine tools.
 *
 * This module stays dependency-free (no React, no zustand store): the store
 * imports engine/tool-executors, so importing the store from tool-executors
 * would create an import cycle. Engine tools need to request the preview pane
 * while the DB inspector is open, because showing DbPanel unmounts PreviewPanel
 * and removes #preview-iframe from the DOM.
 */

export type RightPane = "preview" | "db";

let currentPane: RightPane = "preview";
const listeners = new Set<(pane: RightPane) => void>();

export function getRightPane(): RightPane {
  return currentPane;
}

export function setRightPane(pane: RightPane): void {
  if (currentPane === pane) return;
  currentPane = pane;
  for (const listener of [...listeners]) {
    listener(pane);
  }
}

export function subscribeRightPane(listener: (pane: RightPane) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function ensurePreviewPane(): void {
  if (currentPane !== "preview") {
    setRightPane("preview");
  }
}
