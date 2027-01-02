import type { CheckpointInfo, ChatMessage } from "../types";
import type { CheckpointRestoreResponse } from "./db-safety";
import { getAppId } from "../engine/tool-executors";

/**
 * Given the current checkpoint index (as used by the preview slider),
 * return how many chat messages should be visible.
 *
 * Each checkpoint (other than "initial") corresponds to the assistant
 * message that recorded that checkpoint's ID.  The visible message
 * count is the index + 1 of that assistant message.
 *
 * For the special "initial" checkpoint we return 0 (empty chat).
 * If no matching message is found (edge case) we fall back to showing
 * all messages so the UI is never stuck with a wrongly-empty chat.
 */
export function getMessageCountForCheckpoint(
  checkpoints: CheckpointInfo[],
  messages: ChatMessage[],
  checkpointIndex: number,
): number {
  if (checkpointIndex < 0 || checkpoints.length === 0) {
    return messages.length;
  }

  const cp = checkpoints[checkpointIndex];
  if (!cp) return messages.length;

  // The synthetic "initial" checkpoint has no matching assistant message
  if (cp.id === "initial") {
    return 0;
  }

  // Walk backwards through messages to find the assistant message that
  // was attached to this checkpoint.  Each AI generation creates a
  // checkpoint and the assistant message stores that checkpoint's ID.
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === "assistant" && messages[i].checkpointId === cp.id) {
      return i + 1;
    }
  }

  // Fallback – shouldn't happen for real checkpoints, but keeps the UI safe
  return messages.length;
}

/**
 * Restore app files to a given checkpoint and clean up future checkpoints
 * （デスクトップ: sidecar が実ファイル <app>/.deskspawn/checkpoints/<id>/ から復元 /
 * Web: IndexedDB のファイルスナップショットから復元 — 監査 2026-08-27 で旧コメント修正）。
 * Throws if the restore fails.
 */
export async function restoreCheckpoint(
  checkpointId: string,
): Promise<CheckpointRestoreResponse | undefined> {
  const pid = getAppId();
  if (!pid) throw new Error("No app selected.");

  // tool-executors の復元処理はプラットフォームで自動分岐
  // （デスクトップ: sidecar 実ファイル / Web: IndexedDB スナップショット）
  const { restoreCheckpoint: engineRestore, deleteCheckpointsAfter } = await import("../engine/tool-executors");
  const result = await engineRestore(pid, checkpointId);
  await deleteCheckpointsAfter(pid, checkpointId);
  return result;
}
