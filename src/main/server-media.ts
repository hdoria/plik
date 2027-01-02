// Asks the person for the camera and the microphone a server's page wants
// (docs/desktop-client.md): which server it is, and then what the system asks.
import { systemPreferences } from "electron";
import type {
  BrowserWindow,
  InputEvent,
  MessageBoxOptions,
  WebContents,
} from "electron";

import { L } from "../shared/lang";
import type { MediaKind } from "../shared/server-media";
import { askOver } from "./ask-over";
import { isYesTooSoon, timed } from "./questions";

// The system only knows the app, or, away from a Mac, asks nothing: which
// server gets the camera is asked here. After a yes too soon the question comes
// back, if it still may (`mayAsk`). Undefined when it didn't: nobody answered.
export async function askForCamera(
  window: BrowserWindow,
  server: string,
  mayAsk: () => boolean
): Promise<boolean | undefined> {
  const question: MessageBoxOptions = {
    buttons: [L("main.servers.allow"), L("main.servers.dontAllow")],
    cancelId: 1,
    defaultId: 1,
    detail: L("main.servers.cameraWhenAsked", {
      action: L("main.servers.takeTheCameraBack"),
      menu: L("main.index.servers"),
    }),
    message: L("main.servers.letItUseTheCamera", { server }),
    type: "question",
  };
  const answer = await timed(async () => await askOver(window, question));
  if (answer === undefined || !isYesTooSoon(answer)) {
    return answer?.response === 0;
  }
  return mayAsk() ? await askForCamera(window, server, mayAsk) : undefined;
}

// What only the person does in a page: its own script can't make one of these.
const TOUCHES = new Set<InputEvent["type"]>([
  "gestureTap",
  "keyDown",
  "mouseDown",
  "rawKeyDown",
  "touchStart",
]);

// The servers told no, until the person does something in their page again: it
// can't ask over and over.
export class Refusals {
  private readonly held = new Set<string>();

  holds(server: string): boolean {
    return this.held.has(server);
  }

  hold(server: string): void {
    this.held.add(server);
  }

  // Every page of a server's, from the start: the one that asked may be gone,
  // and another in its place, by the time the person answers.
  watch(server: string, page: WebContents): void {
    page.on("input-event", (_event, { type }) => {
      if (TOUCHES.has(type)) {
        this.held.delete(server);
      }
    });
  }
}

// On a Mac the system asks once for each device. Asked here, its refusal reaches
// the page as one.
async function systemGives(kinds: readonly MediaKind[]): Promise<boolean> {
  if (process.platform !== "darwin") {
    return true;
  }
  for (const kind of kinds) {
    // oxlint-disable-next-line no-await-in-loop -- one question at a time
    if (!(await systemPreferences.askForMediaAccess(kind))) {
      return false;
    }
  }
  return true;
}

export async function giveMedia(
  kinds: readonly MediaKind[],
  // `stillMay`: the page is on screen and the person lets it, which may have
  // changed while the system asked.
  {
    gotCamera,
    mayUseCamera,
    stillMay,
  }: {
    gotCamera: () => void;
    mayUseCamera: () => Promise<boolean>;
    stillMay: () => boolean;
  },
  answer: (given: boolean) => void
): Promise<void> {
  const camera = kinds.includes("camera");
  let given = false;
  try {
    given =
      kinds.length > 0 &&
      (!camera || (await mayUseCamera())) &&
      (await systemGives(kinds)) &&
      (!camera || stillMay());
  } catch {
    // Not asked is not given.
  }
  if (given && camera) {
    gotCamera();
  }
  answer(given);
}
