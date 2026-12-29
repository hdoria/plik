import { AGENT_FILES } from "../../shared/agent-files";
import { CHANGE_PAUSED } from "../../shared/file-change";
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

interface ChangeProblem {
  scope: "offer" | "draft" | "paused";
  text: string;
}

class OfferUnavailableError extends Error {
  override name = "OfferUnavailableError";
  readonly scope: "offer" | "draft";

  constructor(message = "", scope: "offer" | "draft" = "offer") {
    super(message);
    this.scope = scope;
  }
}

const pending = new UnconfirmedRequests<ChangeProblem | null>();
export const forgetChanges = (): void => {
  pending.clear();
};

interface ChangeEditor {
  // A changed offer invalidates permission to write, but the marked copy can
  // itself cause that change before its receipt arrives.
  current: () => boolean;
  unchanged: () => boolean;
  refresh: () => void;
}

// A failed preflight is not a refusal of the write. An earlier attempt
// might still need this request ID, so leave it pending.
function checkOffer(change: Change, offer: ChangeOffer | null): void {
  if (!offer || offer.agentId !== change.agentId) {
    throw new OfferUnavailableError();
  }
  if (offer.paused) {
    throw new OfferUnavailableError(L("ui.postgresAgents.paused"));
  }
  if (offer.computer !== change.computer) {
    throw new OfferUnavailableError(
      L("shared.fileChange.computerChanged"),
      "draft"
    );
  }
  if (!offer.supported) {
    throw new OfferUnavailableError();
  }
  if (offer.pauseRevision !== change.pauseRevision) {
    throw new OfferUnavailableError(L("shared.fileChange.resumed"), "draft");
  }
}

// Check the receipt before a retry and after a lost answer. Only the digest and
// request id outlive this panel. A refusal ends the attempt.
export async function sendChange(
  change: Change,
  image: ImageUpload | undefined,
  { current, unchanged, refresh }: ChangeEditor
): Promise<ChangeProblem | null> {
  const message = changeMessage(change, image);
  const unavailable = L("ui.fileChange.unavailable");
  if (!message) {
    return { scope: "offer", text: unavailable };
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
  let confirmed = false;
  try {
    const problem = await pending.send(
      key,
      async (clientId): Promise<ChangeProblem | null> => {
        if (!unchanged()) {
          throw new OfferUnavailableError();
        }
        const read = async () =>
          await callWithTimeout(15_000, "fileChange", { id, clientId });
        const offer = await read();
        if (offer?.sent === true) {
          return null;
        }
        if (!unchanged()) {
          throw new OfferUnavailableError();
        }
        checkOffer(change, offer);
        try {
          await callWithTimeout(120_000, "sendMessage", {
            ...message,
            clientId,
          });
        } catch (error) {
          if (
            error instanceof RpcRejection &&
            !(error instanceof FailedError)
          ) {
            // The server refused these notes, even if a new offer arrived
            // in the meantime. Only a pause explanation ends with the pause.
            return {
              scope:
                error instanceof Refused && error.code === CHANGE_PAUSED
                  ? "paused"
                  : "draft",
              text: error.message,
            };
          }
          const after = current() ? await read() : null;
          if (after?.sent !== true) {
            throw error;
          }
        }
        return null;
      }
    );
    confirmed = problem === null;
    return problem;
  } catch (error) {
    if (error instanceof OfferUnavailableError) {
      return { scope: error.scope, text: error.message || unavailable };
    }
    throw error;
  } finally {
    // Even the receipt lookup can discover a missed pause or lose its
    // response. Refresh only the open draft, never repeat the write.
    if (!confirmed && current()) {
      refresh();
    }
  }
}
