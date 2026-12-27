// What scripts/mobile-screens/run.ts decides without running anything: what was asked, and whether a device is one the
// references in mobile/screens/ were made on. Text drawn by another system or at another width is another image.
import { parseArgs } from "node:util";

export type App = "android" | "ios";

export interface Asked {
  devices: Partial<Record<App, string>>;
  update: boolean;
}

export const USAGE = `Usage: npx -y tsx@4.23.16 scripts/mobile-screens/run.ts check|update --ios <simulator id> --android <serial> [--only ios|android]`;

export const IPHONE = {
  model: "com.apple.CoreSimulator.SimDeviceType.iPhone-17-Pro-Max",
  runtime: "com.apple.CoreSimulator.SimRuntime.iOS-27-2",
} as const;

/** What the emulator's system says of itself. */
export const EMULATOR = {
  "ro.build.version.sdk": "37",
  "ro.kernel.qemu": "1",
} as const;
export const EMULATOR_WIDTH = 1080;
const EMULATOR_DENSITY = 420;

export const MAESTRO_VERSION = "2.14.0";

const read = (args: string[]) =>
  parseArgs({
    allowPositionals: true,
    args,
    options: {
      android: { type: "string" },
      ios: { type: "string" },
      only: { type: "string" },
    },
  });

/** What was asked, or why it can't be done. One app alone has to be asked for, so a run of both never passes on one. */
export const parseAsked = (args: string[]): Asked | string => {
  let parsed: ReturnType<typeof read>;
  try {
    parsed = read(args);
  } catch (error) {
    return error instanceof Error ? error.message : USAGE;
  }
  const { positionals, values } = parsed;
  const [command] = positionals;
  if (
    positionals.length !== 1 ||
    (command !== "check" && command !== "update")
  ) {
    return USAGE;
  }
  const { only } = values;
  if (only !== undefined && only !== "ios" && only !== "android") {
    return `--only takes ios or android, not ${only}`;
  }
  const apps: App[] = only === undefined ? ["ios", "android"] : [only];
  const missing = apps.filter((app) => (values[app] ?? "") === "");
  if (missing.length > 0) {
    return `No device given: ${missing.map((app) => `--${app}`).join(" and ")}. mobile/screens/README.md says how to make one.`;
  }
  return {
    devices: Object.fromEntries(apps.map((app) => [app, values[app]])),
    update: command === "update",
  };
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const listOf = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value) ? value.filter(isRecord) : [];

/** Why this simulator can't be used, from `simctl list devices -j`. */
export const iphoneProblem = (listed: unknown, id: string): string | null => {
  const byRuntime = isRecord(listed) ? listed.devices : undefined;
  if (!isRecord(byRuntime)) {
    return "simctl listed no simulators";
  }
  for (const [runtime, devices] of Object.entries(byRuntime)) {
    const found = listOf(devices).find(({ udid }) => udid === id);
    if (found !== undefined) {
      if (
        runtime !== IPHONE.runtime ||
        found.deviceTypeIdentifier !== IPHONE.model
      ) {
        return `The simulator ${id} is ${String(found.deviceTypeIdentifier)} on ${runtime}. The references were made on ${IPHONE.model} on ${IPHONE.runtime}`;
      }
      return found.state === "Booted" ? null : `The simulator ${id} is off`;
    }
  }
  return `There is no simulator ${id}`;
};

/** Why this emulator can't be used, from its properties, `wm size` and `wm density`. */
export const emulatorProblem = (
  serial: string,
  properties: Record<string, string>,
  screen: string
): string | null => {
  const wrong = Object.entries(EMULATOR).flatMap(([name, value]) =>
    properties[name] === value
      ? []
      : [`${name} is "${properties[name] ?? ""}", not ${value}`]
  );
  const width = /Physical size: (?<width>\d+)x/u.exec(screen)?.groups?.width;
  const density = /Physical density: (?<density>\d+)/u.exec(screen)?.groups
    ?.density;
  if (
    width !== String(EMULATOR_WIDTH) ||
    density !== String(EMULATOR_DENSITY)
  ) {
    wrong.push(
      `the screen is ${width ?? "?"} wide at ${density ?? "?"} dpi, not ${EMULATOR_WIDTH} at ${EMULATOR_DENSITY}`
    );
  }
  return wrong.length === 0
    ? null
    : `The references were not made on a device like ${serial}: ${wrong.join(", ")}`;
};
