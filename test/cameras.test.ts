// Which servers' pages have the camera on, as the desktop app knows it
// (src/main/cameras.ts): from Chromium's process for cameras, and from what each
// page says, which alone never has one look off for long.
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

  it("is on again when a page said that it is off and it isn't, however often it says so", () => {
    turnOn("ana");
    cameras.says("ana", false);
    pass(11_000);
    expect(marked()).toStrictEqual([]);
    pass(3000);
    expect(marked()).toStrictEqual(["ana"]);
    for (let time = 0; time < 20; time += 1) {
      cameras.says("ana", true);
      cameras.says("ana", false);
      pass(1000);
      expect(marked()).toStrictEqual(["ana"]);
    }
    fake.runs = false;
    pass(2000);
    expect(marked()).toStrictEqual([]);
  });

  it("is believed again the next time the page gets it", () => {
    turnOn("ana");
    cameras.says("ana", false);
    pass(14_000);
    expect(marked()).toStrictEqual(["ana"]);
    turnOn("ana");
    cameras.says("ana", false);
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

  it("show the one that lied too, once the other is off", () => {
    cameras.says("ana", false);
    pass(60_000);
    cameras.says("bia", false);
    pass(11_000);
    expect(marked()).toStrictEqual([]);
    pass(3000);
    expect(marked()).toContain("ana");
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
