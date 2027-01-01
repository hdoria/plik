// The questions and the notices about the servers (src/main/servers.ts), one at
// a time. Two of them open together, the second click on the one on top could
// go on to answer the one below, which nobody read.
import { setTimeout as wait } from "node:timers/promises";

import { dialog } from "electron";
import type { BrowserWindow, MessageBoxOptions } from "electron";

import { askOver, isCovered } from "./ask-over";
import type { AnsweredByMenuKey } from "./menu-key";
import { TOO_SOON_MS } from "./server-screen";

interface App {
  // Whether a question about the camera or the screen is on its way, or open.
  asking: () => boolean;
  quitting: () => boolean;
  // Its window, on screen and in front, made again if it closed.
  show: () => void;
  window: () => BrowserWindow | null;
}
interface Answer {
  response: number;
  // How long the question was open, in milliseconds.
  took: number;
}
type Leaving = () => boolean;

// Whether the person takes the first button of a question.
export type Agrees = (asks: MessageBoxOptions) => Promise<boolean>;

// Any web page can hand the app link after link: these are all that the person
// gets of them, between the ones still to answer and those of the last minute.
const MOST_FROM_OUTSIDE = 5;
const MINUTE_MS = 60_000;
const BUSY_MS = 100;

async function settled(turn: Promise<unknown>): Promise<void> {
  try {
    await turn;
  } catch {
    // Whoever asked hears of it. The next one still gets its turn.
  }
}

async function withoutWindow(asks: MessageBoxOptions): Promise<number> {
  const { response } = await dialog.showMessageBox(asks);
  return response;
}

export async function timed(
  asks: () => Promise<number | undefined>
): Promise<Answer | undefined> {
  // Before it is asked: one that stops the app is over once that returns.
  const since = performance.now();
  const response = await asks();
  return response === undefined
    ? undefined
    : { response, took: performance.now() - since };
}

// A yes too soon was a click or a key for something else: the question comes
// back, with a time of its own. The system doesn't tell when the question is in
// sight, so the time runs from just before it is asked for.
export const isYesTooSoon = ({ response, took }: Answer): boolean =>
  response === 0 && took < TOO_SOON_MS;

export class Questions {
  // Over once the last one in line is answered, or failed.
  private last: Promise<void> = Promise.resolve();
  // When each one that a link from outside brought was answered.
  private readonly outside = new Set<{ at: number }>();
  private readonly app: App;

  constructor(app: App) {
    this.app = app;
  }

  // Whether the person agreed, by the questions of `asks`, which come one after
  // the other with no other in between.
  async agreed(
    asks: (agrees: Agrees) => Promise<boolean>,
    byMenuKey?: AnsweredByMenuKey
  ): Promise<boolean> {
    const isAgreed = await this.turn(
      async (leaving) =>
        await asks(
          async (question) => await this.agrees(question, leaving, byMenuKey)
        )
    );
    return isAgreed === true;
  }

  async say(
    notice: MessageBoxOptions,
    byMenuKey?: AnsweredByMenuKey
  ): Promise<void> {
    await this.turn(
      async (leaving) => await this.read(notice, leaving, byMenuKey)
    );
  }

  // What a link that the system hands over has to ask or to say. Nothing, once
  // there were too many of them.
  async fromOutside<T>(shows: () => Promise<T>): Promise<T | undefined> {
    for (const one of this.outside) {
      if (performance.now() - one.at >= MINUTE_MS) {
        this.outside.delete(one);
      }
    }
    if (this.outside.size >= MOST_FROM_OUTSIDE) {
      // oxlint-disable-next-line no-console -- the app's log is its output
      console.error("[servers] too many links from outside: one was let go");
      return undefined;
    }
    const one = { at: Infinity };
    this.outside.add(one);
    try {
      return await shows();
    } finally {
      one.at = performance.now();
    }
  }

  // On a Mac, a window minimized or hidden takes along the question over it. One
  // more link, or the same again, brings it back: nothing else would show.
  bringBack(): void {
    const window = this.app.window();
    if (isCovered(window) && window?.isVisible() !== true) {
      this.app.show();
    }
  }

  // Nothing, for one whose turn comes in an app that is quitting since: a
  // question then would hold it open.
  private async turn<T>(
    takes: (leaving: Leaving) => Promise<T>
  ): Promise<T | undefined> {
    const isQuitting = this.app.quitting();
    const leaving = (): boolean => this.app.quitting() !== isQuitting;
    const { last } = this;
    this.bringBack();
    const turn = (async () => {
      await last;
      return leaving() ? undefined : await takes(leaving);
    })();
    this.last = settled(turn);
    return await turn;
  }

  // A no always counts, unless it is of the key that chose the question in the
  // menu.
  private async agrees(
    question: MessageBoxOptions,
    leaving: Leaving,
    byMenuKey?: AnsweredByMenuKey
  ): Promise<boolean> {
    const answer = await this.read(question, leaving, byMenuKey);
    return answer !== undefined && isYesTooSoon(answer)
      ? await this.agrees(question, leaving, byMenuKey)
      : answer?.response === 0;
  }

  // A no, or the end of a notice, that the menu's key gave by itself: nobody
  // read it, so it comes back once that key is let go.
  private async read(
    asks: MessageBoxOptions,
    leaving: Leaving,
    byMenuKey?: AnsweredByMenuKey
  ): Promise<Answer | undefined> {
    if (byMenuKey === undefined) {
      return await this.ask(asks, leaving);
    }
    // Linux tells Esc apart from the button it stands for, and Esc is never the
    // menu's key.
    const no = asks.cancelId ?? 0;
    const esc = process.platform === "linux" ? (asks.buttons?.length ?? 1) : no;
    const answer = await this.ask({ ...asks, cancelId: esc }, leaving);
    if (answer === undefined) {
      return undefined;
    }
    if (esc !== no && answer.response === esc) {
      return { ...answer, response: no };
    }
    return answer.response === no && (await byMenuKey(answer.took))
      ? await this.read(asks, leaving, byMenuKey)
      : answer;
  }

  // On a Mac, a question with no window stops the whole app until the answer.
  // One over the app's window doesn't, but is out of sight with it: a window
  // that is closed, hidden or minimized comes back first. Elsewhere it needs
  // none, and stays when the app's window closes.
  private async ask(
    asks: MessageBoxOptions,
    leaving: Leaving
  ): Promise<Answer | undefined> {
    if (process.platform !== "darwin") {
      return leaving()
        ? undefined
        : await timed(async () => await withoutWindow(asks));
    }
    // Another is over the window already, such as the one to restart, or about to
    // be. A Mac would keep the second one waiting unseen, with its time running.
    while (this.app.asking() || isCovered(this.app.window())) {
      // oxlint-disable-next-line no-await-in-loop -- until the window is free
      await wait(BUSY_MS);
    }
    if (leaving()) {
      return undefined;
    }
    if (this.app.window()?.isVisible() !== true) {
      this.app.show();
    }
    const window = this.app.window();
    const answer = await timed(async () =>
      window === null ? await withoutWindow(asks) : await askOver(window, asks)
    );
    // Its window closed before anyone answered: it is still to be asked.
    return answer ?? (await this.ask(asks, leaving));
  }
}
