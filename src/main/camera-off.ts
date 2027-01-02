// Turns the camera off for every page (docs/desktop-client.md): the app's window
// closed, and nobody sees any more that it is on. Electron can't take a camera
// back from a page, which may keep a copy of it or say nothing. Chromium has the
// camera in a process of its own, and with that process gone every copy ends,
// while a call's sound, which isn't there, goes on. Chromium starts it again by
// itself, or when a page next asks for a camera or for the list of them, and a
// camera that wasn't sending just then may go on in the new one: it is ended
// again and again, until there is a window.
import { randomInt } from "node:crypto";

import { app } from "electron";

const CAMERA = "video_capture.mojom.VideoCaptureService";
// Between the page being told and it no longer mattering what it did.
const LET_IT_MS = 500;
// Close together at first, and then for as long as it takes, further apart: a
// Mac starts that process again each time.
const CLOSE_MS = 100;
const CLOSE_TIMES = 30;
const APART_MS = 10_000;
// That many, with the window open: a minute or so.
const APART_TIMES = 6;
// As a window opens, and over before anyone can turn the camera on in it: asked
// for right after that process ended, there would be no camera.
const OPENING_TIMES = 5;

// Chromium keeps the list of cameras, and asked for it as that process ends, it
// would keep an empty one: there would be no camera until the app opens again.
// Called before the app is ready.
export function keepNoCameraList(): void {
  const off = app.commandLine.getSwitchValue("disable-features");
  app.commandLine.appendSwitch(
    "disable-features",
    [off, "MediaDevicesSystemMonitorCaching"].filter(Boolean).join(",")
  );
}

const cameraProcesses = (): number[] =>
  app
    .getAppMetrics()
    .flatMap(({ pid, serviceName }) => (serviceName === CAMERA ? [pid] : []));

// Whether any page may have a camera on. Without that process, none has.
export const cameraRuns = (): boolean => cameraProcesses().length > 0;

function endCamera(): void {
  for (const pid of cameraProcesses()) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // Gone already.
    }
  }
}

// Never at a time that a page could know.
const anywhereNear = (ms: number): number => randomInt(ms / 2, ms + ms / 2);

export class CameraOff {
  // Until a page gets one, there is none to turn off.
  private given = false;
  // Without a window, nothing makes it end fewer times.
  private isShut = false;
  private next: NodeJS.Timeout | undefined;

  // A page is getting the camera.
  gave(): void {
    this.given = true;
    this.stop();
  }

  // The window closed.
  start(): void {
    this.stop();
    this.isShut = true;
    if (this.given) {
      this.after(LET_IT_MS, CLOSE_TIMES, Infinity);
    }
  }

  // Off until a page gets one again. Briefly where nobody asked for it: another
  // page that wants a camera meanwhile finds none.
  now(isBrief: boolean): void {
    this.end(
      isBrief ? OPENING_TIMES : CLOSE_TIMES,
      this.isShut ? Infinity : APART_TIMES
    );
  }

  // Another is about to open.
  finish(): void {
    this.isShut = false;
    if (this.next !== undefined) {
      this.end(OPENING_TIMES, 0);
    }
  }

  private stop(): void {
    clearTimeout(this.next);
    this.next = undefined;
  }

  // So many times close together, and then so many further apart.
  private end(close: number, apart: number): void {
    endCamera();
    this.stop();
    if (close > 1) {
      this.after(anywhereNear(CLOSE_MS), close - 1, apart);
    } else if (apart > 0) {
      this.after(anywhereNear(APART_MS), 1, apart - 1);
    }
  }

  private after(ms: number, close: number, apart: number): void {
    this.next = setTimeout(() => {
      this.end(close, apart);
    }, ms);
  }
}
