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
    // Chromium starts it again each time, with a camera that wasn't sending just
    // then: some more, further apart.
    pass(1000);
    const close = kill.mock.calls.length;
    pass(90_000);
    expect(kill).toHaveBeenCalledTimes(close + 6);
    // On a Mac and on Windows it stays: not for as long as the app is open.
    expect(vi.getTimerCount()).toBe(0);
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

  it("is believed again the next time its page gets it, also after the app had to end one", () => {
    turnOn("ana");
    cameras.says("ana", false);
    // The person looks at the list of devices, which keeps that process.
    pass(13_000);
    fake.runs = false;
    pass(5000);
    turnOn("ana");
    turnOn("bia");
    expect(marked()).toStrictEqual(["ana", "bia"]);
    cameras.says("ana", false);
    expect(marked()).toStrictEqual(["bia"]);
    kill.mockClear();
    cameras.takeBack("ana");
    pass(60_000);
    // Not in this, where its word counts for nothing.
    expect(reopened.mock.calls).toStrictEqual([["ana"]]);
    expect(kill).not.toHaveBeenCalled();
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

  it.each([
    { act: () => {}, says: "nothing" },
    {
      act: () => {
        cameras.says("ana", false);
      },
      says: "that it is off",
    },
    {
      act: () => {
        cameras.says("ana", false);
        cameras.says("ana", true);
      },
      says: "that it is off, and on again",
    },
  ])(
    "closes its page with another server's camera on, which stays, when it says $says",
    ({ act }) => {
      turnOn("ana");
      turnOn("bia");
      cameras.takeBack("ana");
      act();
      pass(499);
      expect(reopened).not.toHaveBeenCalled();
      pass(1);
      expect(reopened.mock.calls).toStrictEqual([["ana"]]);
      expect(marked()).toStrictEqual(["bia"]);
      pass(120_000);
      expect(reopened).toHaveBeenCalledOnce();
      expect(kill).not.toHaveBeenCalled();
      expect(marked()).toStrictEqual(["bia"]);
    }
  );

  it("closes it too when it said long ago that it is off", () => {
    turnOn("ana");
    cameras.says("ana", false);
    pass(20_000);
    turnOn("bia");
    kill.mockClear();
    pass(120_000);
    cameras.takeBack("ana");
    pass(500);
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
    // That process stays, as on a Mac, and isn't ended for ever. Past the last
    // of those close together, and before the first further apart.
    pass(2500);
    kill.mockClear();
    pass(90_000);
    expect(kill).toHaveBeenCalledTimes(6);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("closes its page when another one gets a camera meanwhile", () => {
    turnOn("ana");
    cameras.takeBack("ana");
    pass(600);
    expect(reopened).not.toHaveBeenCalled();
    turnOn("bia");
    kill.mockClear();
    expect(reopened.mock.calls).toStrictEqual([["ana"]]);
    pass(15_000);
    turnOn("bia");
    pass(15_000);
    // Ending it now would end the other one's.
    expect(kill).not.toHaveBeenCalled();
    expect(reopened).toHaveBeenCalledOnce();
    expect(marked()).toStrictEqual(["bia"]);
  });

  it("closes its page when another one gets a camera a minute after", () => {
    turnOn("ana");
    cameras.takeBack("ana");
    pass(60_000);
    turnOn("bia");
    expect(reopened.mock.calls).toStrictEqual([["ana"]]);
  });

  it("leaves a page that got no camera alone when another one gets it after", () => {
    cameras.takeBack("ana");
    pass(600);
    turnOn("bia");
    pass(60_000);
    expect(reopened).not.toHaveBeenCalled();
    expect(marked()).toStrictEqual(["bia"]);
  });

  it("leaves its page alone when it got no camera since it was opened", () => {
    turnOn("ana");
    cameras.gone("ana");
    turnOn("bia");
    cameras.takeBack("ana");
    pass(60_000);
    expect(reopened).not.toHaveBeenCalled();
    expect(kill).not.toHaveBeenCalled();
    expect(marked()).toStrictEqual(["bia"]);
  });

  it("leaves its page alone when it gets the camera again, with a new yes", () => {
    turnOn("ana");
    cameras.takeBack("ana");
    pass(600);
    turnOn("ana");
    kill.mockClear();
    pass(60_000);
    expect(reopened).not.toHaveBeenCalled();
    expect(kill).not.toHaveBeenCalled();
    expect(marked()).toStrictEqual(["ana"]);
  });

  it("leaves its page alone when another one gets a camera long after", () => {
    turnOn("ana");
    cameras.takeBack("ana");
    pass(90_500);
    turnOn("bia");
    pass(60_000);
    expect(reopened).not.toHaveBeenCalled();
    expect(marked()).toStrictEqual(["bia"]);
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

  it("ends it too in a page that said long ago that it is off", () => {
    turnOn("ana");
    cameras.says("ana", false);
    pass(120_000);
    kill.mockClear();
    cameras.takeBack("ana");
    pass(500);
    expect(kill).toHaveBeenCalledWith(13, "SIGKILL");
  });

  it("ends nothing in a server whose camera is off, with another one's on", () => {
    turnOn("bia");
    cameras.takeBack("ana");
    pass(60_000);
    expect(kill).not.toHaveBeenCalled();
    expect(reopened).not.toHaveBeenCalled();
    expect(marked()).toStrictEqual(["bia"]);
  });

  it("goes on ending it without a window, until there is one again", () => {
    turnOn("ana");
    // The app's window closes, and the yes is taken back in the menu after.
    cameras.clear();
    off.start();
    pass(1000);
    cameras.takeBack("ana");
    pass(600_000);
    kill.mockClear();
    pass(60_000);
    expect(kill).toHaveBeenCalledWith(13, "SIGKILL");
    off.finish();
    pass(1000);
    kill.mockClear();
    cameras.takeBack("ana");
    pass(600_000);
    kill.mockClear();
    pass(60_000);
    expect(kill).not.toHaveBeenCalled();
  });

  it("lets Chromium end its process in its own time after", () => {
    turnOn("ana");
    cameras.takeBack("ana");
    pass(500 + 4500);
    const before = kill.mock.calls.length;
    // It started again by itself, and nobody uses it.
    pass(1500);
    fake.runs = false;
    pass(120_000);
    expect(kill).toHaveBeenCalledTimes(before);
    expect(vi.getTimerCount()).toBe(0);
  });
});
