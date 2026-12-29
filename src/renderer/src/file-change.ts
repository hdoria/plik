import { AGENT_FILES, FILES_CHOSEN } from "../../shared/agent-files";
import { CHANGE_PAUSED, CHANGE_RESUMED } from "../../shared/file-change";
import type { ChangeOffer } from "../../shared/file-change";
import { L } from "../../shared/lang";
import { decodedLength } from "../../shared/message-attachments";
import type { Params } from "../../shared/rpc";
import type { Artifact, ImageUpload } from "../../shared/types";
import { digestOf } from "./digest";
import type { PictureMark } from "./picture-marks";
import { callWithTimeout } from "./rpc";
import { FailedError, Refused, RpcRejection } from "./rpc-errors";
import { sessionScope } from "./session";
import { UnconfirmedRequests } from "./unconfirmed-requests";

export type FileNote = PictureMark | { line: number; text: string };
export interface Change {
  agentId: string;
  computer: boolean;
  file: Artifact;
  handle: string;
  notes: FileNote[];
  pauseRevision: number;
  threadId?: string;
  viewer: string;
}

export function requestText({ file, handle, notes }: Change): string {
  const picture = file.kind === "image";
  const title = picture
    ? L("ui.work.aboutThePicture", {
        title: file.name,
        n: notes.length,
        hasMarks: true,
      })
    : L("ui.work.changesInTheCode");
  const lines = notes.map((note, i) => {
    const where =
      "line" in note
        ? L("ui.work.lineOfFile", {
            path: file.name,
            line: note.line,
            hasLine: true,
            code: "",
            hasCode: false,
          })
        : `(${Math.round(note.x * 100)}%, ${Math.round(note.y * 100)}%)`;
    return `${i + 1}. ${where} ${note.text.trim()}`;
  });
  return `${handle ? `@${handle} ` : ""}${title}\n\n${lines.join("\n")}`;
}

export function changeMessage(
  change: Change,
  image?: ImageUpload
): Params<"sendMessage"> | undefined {
  const { agentId, file, notes, threadId } = change;
  if (
    !notes.length ||
    notes.some((note) => !note.text.trim()) ||
    (file.kind === "image") !== !!image ||
    file.size > AGENT_FILES.bytes
  ) {
    return undefined;
  }
  if (image) {
    const size = decodedLength(image.data);
    if (
      image.marks !== file.id ||
      size <= 0 ||
      size > AGENT_FILES.bytes ||
      size + file.size > AGENT_FILES.total
    ) {
      return undefined;
    }
  }
  return {
    chosenComputer: change.computer,
    pauseRevision: change.pauseRevision,
    chosenFiles: [file.id],
    conversationId: file.conversationId,
    shareFilesWith: [agentId],
    text: requestText(change),
    threadId,
    ...(image ? { images: [image], shareFiles: true } : {}),
  };
}

class OfferUnavailableError extends Error {
  override name = "OfferUnavailableError";
}

const pending = new UnconfirmedRequests<string>();
export const forgetChanges = (): void => {
  pending.clear();
};

interface ChangeEditor {
  // A changed offer invalidates permission to write, but the marked copy can
  // itself cause that change before its receipt arrives.
  current: () => boolean;
  unchanged: () => boolean;
  refresh: (reason: "availability" | "consent" | "paused") => void;
}

// The view can miss a notification. Re-read the full offer before asking
// for fresh permission, without using this last check to send anything.
function checkOffer(
  change: Change,
  offer: ChangeOffer | null,
  refresh: ChangeEditor["refresh"]
): void {
  if (!offer || offer.agentId !== change.agentId) {
    refresh("availability");
    throw new OfferUnavailableError();
  }
  if (offer.paused) {
    refresh("availability");
    throw new OfferUnavailableError(L("ui.postgresAgents.paused"));
  }
  if (offer.computer !== change.computer) {
    refresh("consent");
    throw new OfferUnavailableError(L("shared.fileChange.computerChanged"));
  }
  if (!offer.supported) {
    refresh("availability");
    throw new OfferUnavailableError();
  }
  if (offer.pauseRevision !== change.pauseRevision) {
    refresh("consent");
    throw new OfferUnavailableError(L("shared.fileChange.resumed"));
  }
}

// Check the receipt before a retry and after a lost answer. Only the digest and
// request id outlive this panel. A refusal ends the attempt.
export async function sendChange(
  change: Change,
  image: ImageUpload | undefined,
  { current, unchanged, refresh }: ChangeEditor
): Promise<string> {
  const message = changeMessage(change, image);
  const unavailable = L("ui.fileChange.unavailable");
  if (!message) {
    return unavailable;
  }
  const { id } = change.file;
  // The same notes can render differently after a rename, language change or
  // new offer. The receipt belongs to the person's choices, before rendering.
  const key = digestOf(
    JSON.stringify([
      sessionScope(),
      change.viewer,
      change.file.conversationId,
      change.threadId,
      change.agentId,
      id,
      change.notes.map((note) =>
        "line" in note
          ? [note.line, note.text.trim()]
          : [note.x, note.y, note.text.trim()]
      ),
    ])
  );
  try {
    return await pending.send(key, async (clientId) => {
      if (!unchanged()) {
        throw new OfferUnavailableError();
      }
      const read = async () =>
        await callWithTimeout(15_000, "fileChange", { id, clientId });
      const offer = await read();
      if (offer?.sent === true) {
        return "";
      }
      if (!unchanged()) {
        // A newer offer might itself predate a missed change. Do not
        // write with either permission, even when the draft is still here.
        if (current()) {
          refresh("availability");
        }
        throw new OfferUnavailableError();
      }
      checkOffer(change, offer, refresh);
      try {
        await callWithTimeout(120_000, "sendMessage", { ...message, clientId });
      } catch (error) {
        if (error instanceof RpcRejection && !(error instanceof FailedError)) {
          // A refresh while the write was in flight invalidated permission,
          // but the refusal still concerns the same open draft.
          if (error instanceof Refused && current()) {
            if (error.code === CHANGE_PAUSED) {
              refresh("paused");
            } else if (
              error.code === CHANGE_RESUMED ||
              error.code === FILES_CHOSEN
            ) {
              refresh("consent");
            }
          }
          return error.message;
        }
        const after = current() ? await read() : null;
        if (after?.sent !== true) {
          throw error;
        }
      }
      return "";
    });
  } catch (error) {
    if (error instanceof OfferUnavailableError) {
      return error.message || unavailable;
    }
    throw error;
  }
}
