// What the mobile screens command decides before it touches a device (scripts/mobile-screens/asked.ts).
import { expect, test } from "vitest";

import {
  emulatorProblem,
  IPHONE,
  iphoneProblem,
  parseAsked,
  USAGE,
} from "../scripts/mobile-screens/asked";

const SIMULATOR = "11111111-2222-3333-4444-555555555555";
const SERIAL = "emulator-5570";

test("a check of both apps takes a device for each", () => {
  expect(
    parseAsked(["check", "--ios", SIMULATOR, "--android", SERIAL])
  ).toStrictEqual({
    devices: { android: SERIAL, ios: SIMULATOR },
    update: false,
  });
});

test("one app can be asked for alone, and redone", () => {
  expect(
    parseAsked(["update", "--only", "android", "--android", SERIAL])
  ).toStrictEqual({ devices: { android: SERIAL }, update: true });
});

test("one device doesn't pass for a check of both apps", () => {
  expect(parseAsked(["check", "--ios", SIMULATOR])).toMatch(
    /^No device given: --android\./u
  );
  expect(parseAsked(["check"])).toMatch(
    /^No device given: --ios and --android\./u
  );
  expect(parseAsked(["check", "--only", "ios", "--ios", ""])).toMatch(
    /^No device given: --ios\./u
  );
});

test("what isn't understood is refused", () => {
  expect(parseAsked([])).toBe(USAGE);
  expect(parseAsked(["look"])).toBe(USAGE);
  expect(parseAsked(["check", "update"])).toBe(USAGE);
  expect(parseAsked(["check", "--only", "web"])).toMatch(/not web$/u);
  expect(parseAsked(["check", "--booted"])).toMatch(/--booted/u);
});

const listed = (
  device: Record<string, unknown>,
  runtime: string = IPHONE.runtime
) => ({
  devices: {
    [runtime]: [
      {
        deviceTypeIdentifier: IPHONE.model,
        state: "Booted",
        udid: SIMULATOR,
        ...device,
      },
    ],
  },
});

test("only a simulator like the one of the references will do", () => {
  expect(iphoneProblem(listed({}), SIMULATOR)).toBeNull();
  expect(iphoneProblem(listed({ state: "Shutdown" }), SIMULATOR)).toMatch(
    /is off$/u
  );
  expect(
    iphoneProblem(listed({ deviceTypeIdentifier: "another" }), SIMULATOR)
  ).toMatch(/is another on/u);
  expect(iphoneProblem(listed({}, "another"), SIMULATOR)).toMatch(
    /on another\./u
  );
  expect(iphoneProblem(listed({ udid: "another" }), SIMULATOR)).toMatch(
    /^There is no simulator/u
  );
});

test("an answer simctl never gives is a problem, not a pass", () => {
  for (const answer of [null, "", { devices: [] }, { devices: { x: 1 } }]) {
    expect(iphoneProblem(answer, SIMULATOR)).not.toBeNull();
  }
});

const properties = { "ro.build.version.sdk": "37", "ro.kernel.qemu": "1" };
const screen = "Physical size: 1080x2400\nPhysical density: 420";

test("only an emulator like the one of the references will do", () => {
  expect(emulatorProblem(SERIAL, properties, screen)).toBeNull();
  // What a run that was killed leaves behind: the next one sets it again.
  expect(
    emulatorProblem(
      SERIAL,
      properties,
      "Physical size: 1080x2400\nOverride size: 1080x4800\nPhysical density: 420"
    )
  ).toBeNull();
  expect(
    emulatorProblem(
      SERIAL,
      { ...properties, "ro.build.version.sdk": "36" },
      screen
    )
  ).toMatch(/sdk is "36", not 37$/u);
  // A real phone.
  expect(
    emulatorProblem(SERIAL, { "ro.build.version.sdk": "37" }, screen)
  ).toMatch(/qemu is "", not 1$/u);
  expect(
    emulatorProblem(
      SERIAL,
      properties,
      "Physical size: 1440x3120\nPhysical density: 560"
    )
  ).toMatch(/1440 wide at 560 dpi/u);
  expect(emulatorProblem(SERIAL, properties, "")).toMatch(/\? wide/u);
});
