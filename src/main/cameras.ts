// Which servers' pages have the camera on (docs/desktop-client.md). Electron
// doesn't tell when a page is done with it. What the app knows by itself is the
// pages it gave the camera to, and that without Chromium's process for cameras
// none is on. With it, one may be: on Linux it ends some seconds after the last
// camera, and on a Mac and on Windows it stays, to see devices come and go. Only
// the pages can say more. One that says nothing has it on. One that says it is
// off is believed until the app gives it a camera again, which it does only on
// screen. Where every page says so and that process goes on, the app ends it,
// a few times and no more, in case one of them lied.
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
// More than that, where the page is closed instead: its call stops for a moment.
const SAYS_MS = 1500;

export class Cameras {
  private readonly app: App;
  private readonly pages = new Map<string, Page>();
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
    this.after(LET_IT_MS, server, false);
  }

  private after(ms: number, server: string, isLast: boolean): void {
    setTimeout(() => {
      this.takeNow(server, isLast);
    }, ms);
  }

  // Ending that process ends every camera: with another server's on, this one's
  // is off by its page's word, or with its page.
  private takeNow(server: string, isLast: boolean): void {
    const page = this.pages.get(server);
    if (page?.isTaken === false) {
      return;
    }
    const isOtherOn = [...this.pages.values()].some(
      (one) => one.offAt === undefined && !one.isTaken
    );
    if (!isOtherOn) {
      this.end(false);
      this.tell();
    } else if (page !== undefined && page.offAt === undefined) {
      if (isLast) {
        this.app.reopen(server);
      } else {
        this.after(SAYS_MS, server, true);
      }
    }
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
