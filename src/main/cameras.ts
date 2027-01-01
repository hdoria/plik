// Which servers' pages have the camera on (docs/desktop-client.md). Electron
// doesn't tell when a page is done with it. What the app knows by itself is the
// pages it gave the camera to, and whether Chromium's process for cameras runs:
// it does while any page has one on, and some seconds more. Which of them it
// runs for, only the pages can say. One that says nothing has it on, and one
// that says it is off is believed for as long as another has it on, or that
// process may take to end.
import { cameraRuns, ENDS_MS } from "./camera-off";
import type { CameraOff } from "./camera-off";

interface App {
  // Whose camera is on changed.
  changed: () => void;
  off: CameraOff;
  // Closes a server's page, whatever it has on, and opens it again.
  reopen: (server: string) => void;
}
interface Page {
  // It said that its camera is off, and a camera went on with no other on.
  isDoubted: boolean;
  isOff: boolean;
  // The person took the yes back.
  isTaken: boolean;
}

const LOOK_MS = 1000;
// Chromium starts that process again at times: gone is gone twice.
const LOOKS = 2;
// It ends that process 5 seconds after the last camera stops, or after a page
// asks which ones there are: the microphone turned on right after does.
const LINGERS_MS = 12_000;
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
  // Since when every page says that it is off.
  private quietAt: number | undefined;
  private told = "";

  constructor(app: App) {
    this.app = app;
  }

  isOn(server: string): boolean {
    const page = this.pages.get(server);
    return this.runs && page !== undefined && (!page.isOff || page.isDoubted);
  }

  // Its page is getting the camera.
  gave(server: string): void {
    this.pages.set(server, { isDoubted: false, isOff: false, isTaken: false });
    this.isSeen = false;
    this.givenAt = performance.now();
    this.looking ??= setInterval(() => {
      this.look();
    }, LOOK_MS);
    this.look();
  }

  // What the page says of its own camera, or that another page took its place.
  says(server: string, isOn: boolean): void {
    const page = this.pages.get(server);
    if (page !== undefined) {
      page.isOff = !isOn;
      this.tell();
    }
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
      this.end(server, isLast);
    }, ms);
  }

  // Ending that process ends every camera: with another server's on, this one's
  // is off by its page's word, or with its page.
  private end(server: string, isLast: boolean): void {
    const page = this.pages.get(server);
    if (page?.isTaken !== true) {
      return;
    }
    const all = [...this.pages.values()];
    if (!all.some((one) => !one.isOff && !one.isTaken)) {
      this.endAll(all);
      this.tell();
    } else if (!page.isOff && isLast) {
      this.app.reopen(server);
    } else if (!page.isOff) {
      this.after(SAYS_MS, server, true);
    }
  }

  private endAll(pages: Page[]): void {
    this.app.off.now();
    for (const page of pages) {
      page.isOff = true;
    }
    this.quietAt = performance.now() + ENDS_MS;
  }

  private look(): void {
    if (cameraRuns()) {
      this.isSeen = true;
      this.missed = 0;
      this.runs = true;
      this.doubt();
    } else {
      this.missed += 1;
      this.runs &&= this.missed < LOOKS;
      const isLate = performance.now() - this.givenAt >= STARTS_MS;
      if (!this.runs && (this.isSeen || isLate)) {
        this.pages.clear();
      }
    }
    this.tell();
  }

  // Every page says that it is off, and a camera is on: none is believed until
  // that process ends. One of them may be the one who shouldn't have it.
  private doubt(): void {
    const all = [...this.pages.values()];
    if (!all.every((page) => page.isOff)) {
      this.quietAt = undefined;
      return;
    }
    this.quietAt ??= performance.now();
    if (performance.now() - this.quietAt < LINGERS_MS) {
      return;
    }
    for (const page of all) {
      page.isDoubted = true;
    }
    if (all.some((page) => page.isTaken)) {
      this.endAll(all);
    }
  }

  private tell(): void {
    if (this.pages.size === 0) {
      clearInterval(this.looking);
      this.looking = undefined;
      this.quietAt = undefined;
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
