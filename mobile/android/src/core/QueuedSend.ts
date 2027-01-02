import { goesFurther, sameAgents } from "./AgentFiles";
import type { FileLeave } from "./AgentFiles";
import type { Agent } from "./Models";
import { mayRepeat } from "./Outgoing";
import type { ThreadStanding } from "./ThreadRoots";

interface QueuedMessage {
  readonly created: number;
  readonly doubt?: boolean;
  readonly sure?: boolean;
  readonly thread: string | null;
  readonly leave?: FileLeave;
}

interface Current {
  readonly conversation: boolean;
  readonly review: boolean;
  readonly refreshed: boolean;
  readonly called: readonly Agent[];
  readonly thread: ThreadStanding | null;
  readonly computers: "unchecked" | "known" | "unknown";
  readonly opens: (agent: Agent) => boolean;
}

// Run synchronously before each lookup and again before dispatch. Never carry a
// decision about the recipients across a wait for the thread or the computers.
export function nextSendStep(item: QueuedMessage, now: Current) {
  if (!now.conversation || now.review) {
    return "hold";
  }
  if (mayRepeat(item) && !item.sure) {
    return "duplicate";
  }
  if (item.leave && !sameAgents(item.leave, now.called)) {
    return "recipients";
  }
  if (item.thread !== null && now.thread !== "here") {
    // A snapshot can invalidate a confirmed root during the computer lookup.
    // Recheck once. A failed lookup still waits for a manual retry.
    if (
      now.thread === null ||
      (now.thread === "looking" && now.computers === "known" && !now.refreshed)
    ) {
      return "checkThread";
    }
    return now.thread === "gone" ? "deleted" : "unknown";
  }
  if (item.leave?.there) {
    if (now.computers === "unchecked") {
      return "checkComputers";
    }
    if (now.computers === "unknown") {
      return "unknown";
    }
    if (goesFurther(item.leave, now.called, now.opens)) {
      return "exposure";
    }
  }
  return "send";
}
