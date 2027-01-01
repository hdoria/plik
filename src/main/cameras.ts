// Which servers' pages have the camera on (docs/desktop-client.md). Electron
// doesn't tell when a page is done with it. What the app knows by itself is the
// pages it gave the camera to, and whether Chromium's process for cameras runs:
// it does while any page has one on, and some seconds more. Which of them it
// runs for, only the pages can say. One that says nothing has it on. One that
// says it is off is believed until the app gives it a camera again, and where
// every page says so and that process goes on, the app ends it: from then on,
// what those pages say isn't enough.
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
  // Its word that the camera is off isn't enough.
  isDoubted: boolean;
  // The person took the yes back.
  isTaken: boolean;
  // Since when it says that its camera is off.
  offAt: number | undefined;
}

const LOOK_MS = 1000;
// Chromium starts that process again at times: gone is gone twice.
const LOOKS = 2;
// It ends that process 5 seconds after the last camera stops, or after a page
// asks which ones there are: the microphone turned on right after does.
const LINGERS_MS = 12_000;
// A page may say that the one before is off while the one it got is opening.
const OPENS_MS = 10_000;
// A camera that never came on: there was none, or the page gave up.
const STARTS_MS = 30_000;
// Between the page being told and it no longer mattering what it did.
const LET_IT_MS = 500;
// More than that, where the page is closed instead: its call stops for a moment.
const SAYS_MS = 1500;

const isOff = ({ isDoubted, offAt }: Page): boolean =>
  offAt !== undefined && !isDoubted;

export class Cameras {
  private readonly app: App;
  private readonly pages = new Map<string, Page>();
  // The servers whose page said that it was off as the app had to end a camera.
  // For as long as the app is open, or a page would only have to ask again.
  private readonly doubted = new Set<string>();
  private looking: NodeJS.Timeout | undefined;
  private runs = false;
  // Whether that process was seen since a page last got the camera, and when
  // that was.
  private isSeen = false;
  private givenAt = 0;
  private missed = 0;
  // Until when the app is ending that process, which comes and goes meanwhile.
  private endsAt = 0;
  private told = "";

  constructor(app: App) {
    this.app = app;
  }

  isOn(server: string): boolean {
    const page = this.pages.get(server);
    return this.runs && page !== undefined && !isOff(page);
  }

  // Its page is getting the camera.
  gave(server: string): void {
    this.givenAt = performance.now();
    this.pages.set(server, {
      givenAt: this.givenAt,
      isDoubted: this.doubted.has(server),
      isTaken: false,
      offAt: undefined,
    });
    this.isSeen = false;
    this.endsAt = 0;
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

  // The person took its yes back, and its page was told.
  takeBack(server: string): void {
    const page = this.pages.get(server);
    if (page !== undefined) {
      page.isTaken = true;
      this.after(LET_IT_MS, server, false);
    }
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
    if (page?.isTaken !== true) {
      return;
    }
    const isOtherOn = [...this.pages.values()].some(
      (one) => !isOff(one) && !one.isTaken
    );
    if (!isOtherOn) {
      this.end(false);
      this.tell();
    } else if (!isOff(page)) {
      if (isLast) {
        this.app.reopen(server);
      } else {
        this.after(SAYS_MS, server, true);
      }
    }
  }

  private end(isBrief: boolean): void {
    this.endsAt = performance.now() + this.app.off.now(isBrief);
    for (const page of this.pages.values()) {
      page.offAt = this.endsAt;
      page.isDoubted = false;
    }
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
      const isOver = this.isSeen || now - this.givenAt >= STARTS_MS;
      if (!this.runs && isOver && now >= this.endsAt) {
        this.pages.clear();
      }
    }
    this.tell();
  }

  // Every page says that it is off, and that process goes on: one of them has a
  // camera on that it doesn't tell of, or a page keeps asking which ones there
  // are. Nobody who told the truth loses anything.
  private endUnsaid(now: number): void {
    const isQuiet = [...this.pages.values()].every(
      ({ offAt }) => offAt !== undefined && now - offAt >= LINGERS_MS
    );
    if (isQuiet && this.pages.size > 0) {
      for (const server of this.pages.keys()) {
        this.doubted.add(server);
      }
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
