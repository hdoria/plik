// Which servers' pages have the camera on, as the desktop app knows it
// (src/main/cameras.ts): from Chromium's process for cameras, and from what each
// page says, which alone never keeps one on that looks off.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => ({
  // Chromium's process for cameras.
  runs: false,
}));
vi.mock(import("electron"), () => {
  const electron: unknown = {
    app: {
      getAppMetrics: () => [
        { pid: 11, type: "Browser" },
        ...(fake.runs
          ? [
              {
                pid: 13,
                serviceName: "video_capture.mojom.VideoCaptureService",
              },
            ]
          : []),
      ],
    },
  };
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a stand-in for what camera-off.ts uses
  return electron as typeof import("electron");
});

const { CameraOff } = await import("../src/main/camera-off");
const { Cameras } = await import("../src/main/cameras");

const changed = vi.fn<() => void>();
const reopened = vi.fn<(server: string) => void>();
const kill = vi.fn<(pid: number, signal?: number | string) => true>();
let off: InstanceType<typeof CameraOff>;
let cameras: InstanceType<typeof Cameras>;

const marked = (): string[] =>
  ["ana", "bia"].filter((server) => cameras.isOn(server));
// As the app does when a page is getting the camera.
const turnOn = (server: string): void => {
  fake.runs = true;
  off.gave();
  cameras.gave(server);
};
const pass = (ms: number): void => {
  vi.advanceTimersByTime(ms);
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(process, "kill").mockImplementation(kill);
  kill.mockReset().mockReturnValue(true);
  changed.mockReset();
  reopened.mockReset();
  fake.runs = false;
  off = new CameraOff();
  cameras = new Cameras({ changed, off, reopen: reopened });
  reopened.mockImplementation((server) => {
    cameras.gone(server);
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("a server's camera", () => {
  it("is on from when its page gets it, and off once the page says so", () => {
    turnOn("ana");
    expect(marked()).toStrictEqual(["ana"]);
    expect(changed).toHaveBeenCalledOnce();
    pass(60_000);
    expect(marked()).toStrictEqual(["ana"]);
    cameras.says("ana", false);
    expect(marked()).toStrictEqual([]);
    expect(changed).toHaveBeenCalledTimes(2);
    pass(5000);
    fake.runs = false;
    pass(60_000);
    expect(changed).toHaveBeenCalledTimes(2);
  });

  it("is on for as long as it is, in a page that never says", () => {
    turnOn("ana");
    pass(60_000);
    expect(marked()).toStrictEqual(["ana"]);
    fake.runs = false;
    pass(2000);
    expect(marked()).toStrictEqual([]);
  });

  it("is ended when its page says that it is off and it isn't", () => {
    turnOn("ana");
    cameras.says("ana", false);
    pass(11_000);
    expect(kill).not.toHaveBeenCalled();
    pass(1000);
    expect(kill).toHaveBeenCalledWith(13, "SIGKILL");
    expect(marked()).toStrictEqual([]);
    expect(reopened).not.toHaveBeenCalled();
    // Chromium started it again each time, until it didn't.
    pass(1000);
    const times = kill.mock.calls.length;
    fake.runs = false;
    pass(60_000);
    expect(kill).toHaveBeenCalledTimes(times);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("is ended again for as long as it goes on", () => {
    turnOn("ana");
    cameras.says("ana", false);
    pass(13_000);
    const times = kill.mock.calls.length;
    pass(11_000);
    expect(kill).toHaveBeenCalledTimes(times);
    pass(3000);
    expect(kill.mock.calls.length).toBeGreaterThan(times);
  });

  it("isn't hidden by a page that says off and on in turns", () => {
    turnOn("ana");
    for (let time = 0; time < 13; time += 1) {
      cameras.says("ana", time >= 10);
      cameras.says("ana", false);
      pass(1000);
    }
    expect(kill).toHaveBeenCalledWith(13, "SIGKILL");
  });

  it("is on when its page says so while it opens, and off only by the app's word after", () => {
    turnOn("ana");
    // The one from before, which another took the place of.
    cameras.says("ana", false);
    cameras.says("ana", true);
    expect(marked()).toStrictEqual(["ana"]);
    pass(10_000);
    cameras.says("ana", false);
    cameras.says("ana", true);
    expect(marked()).toStrictEqual([]);
    turnOn("ana");
    expect(marked()).toStrictEqual(["ana"]);
  });

  it("stays on until it is off, whatever its page says, once the app had to end it", () => {
    turnOn("ana");
    cameras.says("ana", false);
    pass(13_000);
    fake.runs = false;
    pass(5000);
    turnOn("ana");
    cameras.says("ana", false);
    pass(11_000);
    expect(marked()).toStrictEqual(["ana"]);
    fake.runs = false;
    pass(2000);
    expect(marked()).toStrictEqual([]);
  });

  it("doesn't come back when the page only asks which cameras there are, soon after", () => {
    turnOn("ana");
    cameras.says("ana", false);
    // Just before that process would end, which then has five seconds more.
    pass(10_000);
    fake.runs = false;
    pass(60_000);
    expect(changed).toHaveBeenCalledTimes(2);
  });

  it("doesn't go off and on while Chromium starts its process again", () => {
    turnOn("ana");
    fake.runs = false;
    pass(1000);
    fake.runs = true;
    pass(1000);
    expect(marked()).toStrictEqual(["ana"]);
    expect(changed).toHaveBeenCalledOnce();
  });

  it("shows once it comes on, when that takes a while", () => {
    off.gave();
    cameras.gave("ana");
    pass(20_000);
    expect(marked()).toStrictEqual([]);
    fake.runs = true;
    pass(1000);
    expect(marked()).toStrictEqual(["ana"]);
  });

  it("is forgotten when it never came on, and nothing goes on looking for it", () => {
    off.gave();
    cameras.gave("ana");
    pass(31_000);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("is off with its page, and with the app's window", () => {
    turnOn("ana");
    turnOn("bia");
    cameras.gone("ana");
    expect(marked()).toStrictEqual(["bia"]);
    cameras.clear();
    expect(marked()).toStrictEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("the cameras of two servers", () => {
  beforeEach(() => {
    turnOn("ana");
    turnOn("bia");
  });

  it("show both, and each goes off by itself", () => {
    expect(marked()).toStrictEqual(["ana", "bia"]);
    cameras.says("ana", false);
    pass(60_000);
    expect(marked()).toStrictEqual(["bia"]);
  });

  it("show both for as long as one of them says nothing", () => {
    cameras.says("bia", false);
    pass(60_000);
    expect(marked()).toStrictEqual(["ana"]);
  });

  it("never come back in a page that told the truth, when another one doesn't", () => {
    cameras.says("ana", false);
    pass(60_000);
    expect(kill).not.toHaveBeenCalled();
    cameras.says("bia", false);
    const times = changed.mock.calls.length;
    pass(14_000);
    expect(kill).toHaveBeenCalledWith(13, "SIGKILL");
    expect(marked()).toStrictEqual([]);
    expect(changed).toHaveBeenCalledTimes(times);
  });
});

describe("a yes to the camera that the person took back", () => {
  it("ends the camera at once, whatever its page says", () => {
    turnOn("ana");
    cameras.takeBack("ana");
    pass(499);
    expect(kill).not.toHaveBeenCalled();
    pass(1);
    expect(kill).toHaveBeenCalledWith(13, "SIGKILL");
    expect(marked()).toStrictEqual([]);
    expect(reopened).not.toHaveBeenCalled();
  });

  it("leaves another server's camera alone when the page turned its own off", () => {
    turnOn("ana");
    turnOn("bia");
    cameras.takeBack("ana");
    cameras.says("ana", false);
    pass(60_000);
    expect(kill).not.toHaveBeenCalled();
    expect(reopened).not.toHaveBeenCalled();
    expect(marked()).toStrictEqual(["bia"]);
  });

  it("closes a page that doesn't turn it off, and leaves the other server's on", () => {
    turnOn("ana");
    turnOn("bia");
    cameras.takeBack("ana");
    pass(1999);
    expect(reopened).not.toHaveBeenCalled();
    expect(marked()).toStrictEqual(["ana", "bia"]);
    pass(1);
    expect(reopened.mock.calls).toStrictEqual([["ana"]]);
    expect(kill).not.toHaveBeenCalled();
    expect(marked()).toStrictEqual(["bia"]);
  });

  it("ends the camera of a page that lied, once the other server's is off", () => {
    turnOn("ana");
    turnOn("bia");
    cameras.takeBack("ana");
    cameras.says("ana", false);
    pass(60_000);
    cameras.says("bia", false);
    pass(14_000);
    expect(kill).toHaveBeenCalledWith(13, "SIGKILL");
  });

  it("ends it too when the page says that it is on again", () => {
    turnOn("ana");
    turnOn("bia");
    cameras.takeBack("ana");
    cameras.says("ana", false);
    pass(3000);
    cameras.says("ana", true);
    expect(marked()).toStrictEqual(["bia"]);
    cameras.says("bia", false);
    pass(12_000);
    expect(kill).toHaveBeenCalledWith(13, "SIGKILL");
  });

  it("closes a page that the app had to end a camera of, whatever it says", () => {
    turnOn("ana");
    cameras.says("ana", false);
    pass(13_000);
    kill.mockClear();
    turnOn("bia");
    turnOn("ana");
    cameras.takeBack("ana");
    cameras.says("ana", false);
    pass(2000);
    expect(reopened.mock.calls).toStrictEqual([["ana"]]);
    expect(kill).not.toHaveBeenCalled();
    expect(marked()).toStrictEqual(["bia"]);
  });

  it("ends every one that Chromium starts again meanwhile", () => {
    turnOn("ana");
    cameras.takeBack("ana");
    pass(600);
    // Gone between two of them, and back.
    fake.runs = false;
    pass(2000);
    fake.runs = true;
    kill.mockClear();
    pass(500);
    expect(kill).toHaveBeenCalledWith(13, "SIGKILL");
    expect(marked()).toStrictEqual([]);
    // Still the same camera once that is over: it isn't let go.
    pass(20_000);
    kill.mockClear();
    pass(12_000);
    expect(kill).toHaveBeenCalledWith(13, "SIGKILL");
  });

  it("ends both when both were taken back", () => {
    turnOn("ana");
    turnOn("bia");
    cameras.takeBack("ana");
    cameras.takeBack("bia");
    pass(500);
    expect(kill).toHaveBeenCalledWith(13, "SIGKILL");
    expect(marked()).toStrictEqual([]);
  });

  it("ends nothing once the person said yes again", () => {
    turnOn("ana");
    cameras.takeBack("ana");
    turnOn("ana");
    pass(60_000);
    expect(kill).not.toHaveBeenCalled();
    expect(marked()).toStrictEqual(["ana"]);
  });

  it("ends nothing in a server whose camera is off", () => {
    cameras.takeBack("ana");
    pass(60_000);
    expect(kill).not.toHaveBeenCalled();
  });

  it("lets Chromium end its process in its own time after", () => {
    turnOn("ana");
    cameras.takeBack("ana");
    pass(500 + 4500);
    const before = kill.mock.calls.length;
    // It started again by itself, and nobody uses it.
    pass(5000);
    fake.runs = false;
    pass(60_000);
    expect(kill).toHaveBeenCalledTimes(before);
    expect(vi.getTimerCount()).toBe(0);
  });
});
