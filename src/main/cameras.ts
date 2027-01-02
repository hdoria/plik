// Which servers' pages have the camera on (docs/desktop-client.md). Electron
// doesn't tell when a page is done with it. What the app knows by itself is the
// pages it gave the camera to, and that without Chromium's process for cameras
// none is on. With it, one may be: on Linux it ends some seconds after the last
// camera, and on a Mac and on Windows it stays, to see devices come and go. Only
// the pages can say more. One that says nothing has it on. One that says it is
// off is believed until the app gives it a camera again, which it does only on
// screen. Where every page says so and that process goes on, the app ends it,
// a few times and no more, in case one of them lied. Where the person takes the
// yes back, no page's word counts at all.
import { cameraRuns } from "./camera-off";
import type { CameraOff } from "./camera-off";

interface App {
  // Whose camera is on changed.
  changed: () => void;
  off: CameraOff;
  // Closes a server's page, whatever it has on, and opens it again.
  reopen: (server: string) => void;
}
interface Page {
  givenAt: number;
  // The person took the yes back.
  isTaken: boolean;
  // Since when it says that its camera is off.
  offAt: number | undefined;
}

const LOOK_MS = 1000;
// Chromium starts that process again at times: gone is gone twice.
const LOOKS = 2;
// On Linux it ends that process 5 seconds after the last camera stops, or after
// a page asks which ones there are: the microphone turned on right after does.
const LINGERS_MS = 12_000;
// A page may say that the one before is off while the one it got is opening.
const OPENS_MS = 10_000;
// A camera that never came on: there was none, or the page gave up.
const STARTS_MS = 30_000;
// Between the page being told and it no longer mattering what it did.
const LET_IT_MS = 500;
// As long as camera-off.ts goes on ending a camera that the person took back.
const ENDING_MS = 90_000;

export class Cameras {
  private readonly app: App;
  private readonly pages = new Map<string, Page>();
  // Whose page got the camera since it was opened, whatever became of it.
  private readonly had = new Set<string>();
  // Since when the app is ending the camera of one that lost the yes.
  private readonly ending = new Map<string, number>();
  private looking: NodeJS.Timeout | undefined;
  private runs = false;
  // Whether that process was seen since a page last got the camera, and when
  // that was.
  private isSeen = false;
  private givenAt = 0;
  private missed = 0;
  private told = "";

  constructor(app: App) {
    this.app = app;
  }

  isOn(server: string): boolean {
    const page = this.pages.get(server);
    return this.runs && page !== undefined && page.offAt === undefined;
  }

  // Its page is getting the camera.
  gave(server: string): void {
    this.givenAt = performance.now();
    this.pages.set(server, {
      givenAt: this.givenAt,
      isTaken: false,
      offAt: undefined,
    });
    this.isSeen = false;
    this.looking ??= setInterval(() => {
      this.look();
    }, LOOK_MS);
    this.look();
    this.had.add(server);
    this.ending.delete(server);
    // From here on, ending the one that was taken back would end this one too.
    for (const [other, at] of this.ending) {
      if (this.givenAt - at < ENDING_MS) {
        this.app.reopen(other);
      }
    }
  }

  // What the page says of its own camera, or that another page took its place.
  // Only the app's own word turns the mark on again, or a page could hide one by
  // saying off and on in turns.
  says(server: string, isOn: boolean): void {
    const page = this.pages.get(server);
    if (page === undefined) {
      return;
    }
    const now = performance.now();
    if (!isOn) {
      page.offAt ??= now;
    } else if (!page.isTaken && now - page.givenAt < OPENS_MS) {
      page.offAt = undefined;
    }
    this.tell();
  }

  // Its page is gone, and its camera with it.
  gone(server: string): void {
    this.pages.delete(server);
    this.had.delete(server);
    this.ending.delete(server);
    this.tell();
  }

  // The app's window closed: no camera stays on (camera-off.ts).
  clear(): void {
    this.pages.clear();
    this.tell();
  }

  // The person took its yes back, and its page was told. Also one that said long
  // ago that it is off, which may have lied.
  takeBack(server: string): void {
    const page = this.pages.get(server);
    if (page !== undefined) {
      page.isTaken = true;
    }
    setTimeout(() => {
      this.takeNow(server);
    }, LET_IT_MS);
  }

  // Ending that process ends every camera. With another server's on, this one's
  // goes with its page, which stops its call for a moment: what the page says
  // of it may be a lie, and nothing would show it any more.
  private takeNow(server: string): void {
    if (this.pages.get(server)?.isTaken === false) {
      return;
    }
    const isOtherOn = [...this.pages.values()].some(
      (one) => one.offAt === undefined && !one.isTaken
    );
    if (isOtherOn) {
      if (this.had.has(server)) {
        this.app.reopen(server);
      }
      return;
    }
    if (this.had.has(server)) {
      this.ending.set(server, performance.now());
    }
    this.end(false);
    this.tell();
  }

  // That process may well be there again after, which says nothing of them.
  private end(isBrief: boolean): void {
    this.app.off.now(isBrief);
    this.pages.clear();
  }

  private look(): void {
    const now = performance.now();
    if (cameraRuns()) {
      this.isSeen = true;
      this.missed = 0;
      this.runs = true;
      this.endUnsaid(now);
    } else {
      this.missed += 1;
      this.runs &&= this.missed < LOOKS;
      if (!this.runs && (this.isSeen || now - this.givenAt >= STARTS_MS)) {
        this.pages.clear();
      }
    }
    this.tell();
  }

  // Every page says that it is off, and that process goes on: one of them may
  // have a camera on that it doesn't tell of. Who told the truth loses nothing.
  private endUnsaid(now: number): void {
    const isQuiet = [...this.pages.values()].every(
      ({ offAt }) => offAt !== undefined && now - offAt >= LINGERS_MS
    );
    if (isQuiet && this.pages.size > 0) {
      this.end(true);
    }
  }

  private tell(): void {
    if (this.pages.size === 0) {
      clearInterval(this.looking);
      this.looking = undefined;
      this.runs = false;
    }
    const now = [...this.pages.keys()]
      .filter((server) => this.isOn(server))
      .toSorted()
      .join(" ");
    if (now !== this.told) {
      this.told = now;
      this.app.changed();
    }
  }
}
