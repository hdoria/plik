// The invites of the phone apps, compared with reference images (mobile/screens/README.md): builds both apps, starts
// a server with invented people, and has Maestro connect each app to it and look at the list, at two sizes of text.
//   npx -y tsx@4.23.16 scripts/mobile-screens/run.ts check  --ios <simulator id> --android <serial>
//   npx -y tsx@4.23.16 scripts/mobile-screens/run.ts update --ios <simulator id> --android <serial>
// It uses only the two devices it is given, which have to be on, and puts back what it changes in them.
import { execFile } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";

import { screensServer } from "../../test/helpers/screens-server";
import type { ScreensServer } from "../../test/helpers/screens-server";
import {
  EMULATOR,
  EMULATOR_WIDTH,
  emulatorProblem,
  iphoneProblem,
  MAESTRO_VERSION,
  parseAsked,
} from "./asked";
import type { App } from "./asked";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const ROOT = path.join(import.meta.dirname, "../..");
const SCREENS = path.join(ROOT, "mobile/screens");
const IOS = path.join(ROOT, "mobile/ios");
const ANDROID = path.join(ROOT, "mobile/android");
const IOS_BUILD = path.join(IOS, "build-screens");

const maestro = process.env.MAESTRO ?? "maestro";
const xcodegen = process.env.XCODEGEN ?? "xcodegen";
const androidHome =
  process.env.ANDROID_HOME ?? path.join(homedir(), "Library/Android/sdk");
const adb = path.join(androidHome, "platform-tools/adb");

const environment = {
  ...process.env,
  ANDROID_HOME: androidHome,
  DEVELOPER_DIR:
    process.env.DEVELOPER_DIR ?? "/Applications/Xcode.app/Contents/Developer",
  MAESTRO_CLI_ANALYSIS_NOTIFICATION_DISABLED: "true",
  MAESTRO_CLI_NO_ANALYTICS: "true",
  MAESTRO_DISABLE_UPDATE_CHECK: "true",
};

// Stopped by hand, the command under way ends and everything is still put back.
const stopped = new AbortController();
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    stopped.abort();
  });
}

// oxlint-disable-next-line typescript/strict-void-return -- promisify never looks at the child execFile returns
const execute = promisify(execFile);

interface Running {
  cwd?: string;
  env?: Record<string, string>;
  /** Goes on after a stop: what puts things back. */
  always?: boolean;
  timeout?: number;
}

const run = async (
  command: string,
  args: string[],
  { always = false, cwd = ROOT, env = {}, timeout = 30 * SECOND }: Running = {}
): Promise<string> => {
  const { stdout } = await execute(command, args, {
    cwd,
    env: { ...environment, ...env },
    maxBuffer: 64 * 1024 * 1024,
    timeout,
    ...(always ? {} : { signal: stopped.signal }),
  });
  return stdout.trim();
};

/** The end of what a command that failed printed, which is where the reason is. */
const reason = (error: unknown): string => {
  if (!(error instanceof Error)) {
    return String(error);
  }
  const printed = ["stdout", "stderr"]
    .map((name): unknown => Reflect.get(error, name))
    .filter((text) => typeof text === "string")
    .join("\n")
    .trim();
  const late = "killed" in error && error.killed === true;
  return [
    late ? "It took too long, and was stopped" : error.message.split("\n")[0],
    ...printed.split("\n").slice(-30),
  ].join("\n");
};

/** What `look` found wrong. A command that is not there, or fails, is `otherwise`. */
const problem = async (
  look: () => Promise<string | null>,
  otherwise: string
): Promise<string[]> => {
  try {
    const found = await look();
    return found === null ? [] : [found];
  } catch {
    return [otherwise];
  }
};

interface Phone {
  /** How the device is now: what puts it back, one step each. */
  before: (server: ScreensServer) => Promise<(() => Promise<unknown>)[]>;
  build: () => Promise<void>;
  missing: () => Promise<string[]>;
  /** Fixes what changes the image. */
  prepare: (server: ScreensServer) => Promise<void>;
  text: (size: Size) => Promise<void>;
}

const SIZES = ["normal", "large"] as const;
type Size = (typeof SIZES)[number];

const simctl = async (args: string[], options?: Running): Promise<string> =>
  await run("xcrun", ["simctl", ...args], options);

const iphone = (id: string): Phone => ({
  before: async () => {
    const text = await simctl(["ui", id, "content_size"]);
    const appearance = await simctl(["ui", id, "appearance"]);
    return [
      async () =>
        await simctl(["ui", id, "content_size", text], { always: true }),
      async () =>
        await simctl(["ui", id, "appearance", appearance], { always: true }),
    ];
  },
  build: async () => {
    await run(xcodegen, ["generate"], { cwd: IOS, timeout: MINUTE });
    await run(
      "xcodebuild",
      [
        "-project",
        "Tucano.xcodeproj",
        "-scheme",
        "Tucano",
        "-configuration",
        "Debug",
        "-destination",
        `platform=iOS Simulator,id=${id}`,
        "-derivedDataPath",
        IOS_BUILD,
        "build",
      ],
      { cwd: IOS, timeout: 20 * MINUTE }
    );
  },
  missing: async () => [
    ...(await problem(async () => {
      await run(xcodegen, ["--version"]);
      return null;
    }, "XcodeGen, in the PATH or in XCODEGEN")),
    ...(await problem(
      async () =>
        iphoneProblem(JSON.parse(await simctl(["list", "devices", "-j"])), id),
      "Xcode, with its simulators"
    )),
  ],
  prepare: async () => {
    await simctl(["ui", id, "appearance", "light"]);
    await simctl(
      [
        "install",
        id,
        path.join(IOS_BUILD, "Build/Products/Debug-iphonesimulator/Tucano.app"),
      ],
      { timeout: 2 * MINUTE }
    );
  },
  text: async (size) => {
    await simctl([
      "ui",
      id,
      "content_size",
      size === "large" ? "accessibility-large" : "large",
    ]);
  },
});

const PACKAGE = "sh.tucano.android";

const android = (serial: string): Phone => {
  const device = async (args: string[], options?: Running): Promise<string> =>
    await run(adb, ["-s", serial, ...args], options);
  const shell = async (command: string, options?: Running): Promise<string> =>
    await device(["shell", command], options);
  return {
    before: async ({ port }) => {
      const always = true;
      const scale = await shell("settings get system font_scale");
      const night = await shell("cmd uimode night");
      return [
        async () => await shell("wm size reset", { always }),
        async () =>
          await shell(
            scale === "null"
              ? "settings delete system font_scale"
              : `settings put system font_scale ${scale}`,
            { always }
          ),
        async () =>
          await shell(
            `cmd uimode night ${night.endsWith("yes") ? "yes" : "no"}`,
            { always }
          ),
        async () =>
          await device(["reverse", "--remove", `tcp:${port}`], { always }),
      ];
    },
    build: async () => {
      await run(
        "npx",
        ["expo", "prebuild", "--platform", "android", "--no-install"],
        { cwd: ANDROID, timeout: 5 * MINUTE }
      );
      await run(
        "./gradlew",
        ["assembleRelease", "-PreactNativeArchitectures=arm64-v8a"],
        { cwd: path.join(ANDROID, "android"), timeout: 30 * MINUTE }
      );
    },
    missing: async () => [
      ...(existsSync(path.join(ANDROID, "node_modules"))
        ? []
        : ["The Android app's packages: run `npm ci` in mobile/android"]),
      ...(await problem(async () => {
        const read = await Promise.all(
          Object.keys(EMULATOR).map(async (name): Promise<[string, string]> => [
            name,
            await shell(`getprop ${name}`),
          ])
        );
        return emulatorProblem(
          serial,
          Object.fromEntries(read),
          await shell("wm size; wm density")
        );
      }, `The emulator ${serial}, turned on, and adb in ANDROID_HOME`)),
    ],
    prepare: async ({ port }) => {
      // A page this tall shows the whole list, with no scroll, at any size of text. What breaks a title is the width.
      await shell(`wm size ${EMULATOR_WIDTH}x4800`);
      await shell("cmd uimode night no");
      // The server listens only on this machine: the emulator reaches it through adb.
      await device(["reverse", `tcp:${port}`, `tcp:${port}`]);
      await device(
        [
          "install",
          "-r",
          path.join(
            ANDROID,
            "android/app/build/outputs/apk/release/app-release.apk"
          ),
        ],
        { timeout: 3 * MINUTE }
      );
    },
    text: async (size) => {
      // Clearing the app also clears its language, a little later: that has to end before the language is set.
      await shell(`pm clear ${PACKAGE}`);
      await shell("am wait-for-broadcast-idle");
      await shell(`cmd locale set-app-locales ${PACKAGE} --locales pt-BR`);
      await shell(
        `settings put system font_scale ${size === "large" ? "2.0" : "1.0"}`
      );
    },
  };
};

const missingForAll = async (): Promise<string[]> => [
  ...(await problem(async () => {
    const printed = await run(maestro, ["--version"]);
    const version = printed.split("\n").at(-1);
    return version === MAESTRO_VERSION
      ? null
      : `Maestro ${MAESTRO_VERSION}, not ${version}`;
  }, `Maestro ${MAESTRO_VERSION}, in the PATH or in MAESTRO, and Java 17`)),
  ...(await problem(async () => {
    await run("docker", ["version"]);
    return null;
  }, "Docker, running")),
  ...(existsSync(path.join(ROOT, "out/main/server.js"))
    ? []
    : ["The built server: run `npm run build`"]),
];

/** The picture a flow took: Maestro puts it in a folder named after the time. */
const pictureIn = (folder: string): string => {
  const found = readdirSync(folder, {
    encoding: "utf-8",
    recursive: true,
  }).find((file) => path.basename(file) === "list.png");
  if (found === undefined) {
    throw new Error(`Maestro left no picture in ${folder}`);
  }
  return path.join(folder, found);
};

const say = (text: string): void => {
  console.log(text);
};

const seconds = (since: number): string =>
  `${Math.round((Date.now() - since) / SECOND)} s`;

/** One app at one size of text. True when it is as the reference, or became it. */
const look = async (
  { app, id, size }: { app: App; id: string; size: Size },
  {
    artifacts,
    link,
    update,
  }: { artifacts: string; link: string; update: boolean }
): Promise<boolean> => {
  const since = Date.now();
  const folder = path.join(artifacts, `${app}-${size}`);
  mkdirSync(folder);
  const reference = path.join(SCREENS, "references", `${app}-${size}.png`);
  if (!update && !existsSync(reference)) {
    say(
      `${app} ${size}: FAILED, there is no ${path.relative(ROOT, reference)}`
    );
    return false;
  }
  try {
    await run(
      maestro,
      [
        "--device",
        id,
        "test",
        "--test-output-dir",
        folder,
        path.join(SCREENS, `${app}.yaml`),
      ],
      {
        // Maestro gives a flow what starts with MAESTRO_. Out of the command, the key in the link is in no message.
        env: {
          MAESTRO_LINK: link,
          MAESTRO_TEXT: size,
          MAESTRO_UPDATE: update ? "yes" : "no",
        },
        timeout: 5 * MINUTE,
      }
    );
  } catch (error) {
    say(`${app} ${size}: FAILED in ${seconds(since)}. See ${folder}`);
    say(reason(error));
    return false;
  }
  if (update) {
    mkdirSync(path.dirname(reference), { recursive: true });
    copyFileSync(pictureIn(folder), reference);
  }
  say(`${app} ${size}: ${update ? "updated" : "same"}, ${seconds(since)}`);
  return true;
};

const main = async (): Promise<boolean> => {
  const asked = parseAsked(process.argv.slice(2));
  if (typeof asked === "string") {
    say(asked);
    return false;
  }
  const phones = (["ios", "android"] as const).flatMap((app) => {
    const id = asked.devices[app];
    return id === undefined
      ? []
      : [{ app, id, phone: app === "ios" ? iphone(id) : android(id) }];
  });

  const missing = await Promise.all([
    missingForAll(),
    ...phones.map(async ({ phone }) => await phone.missing()),
  ]);
  if (missing.flat().length > 0) {
    say(`Nothing was compared. Missing:\n- ${missing.flat().join("\n- ")}`);
    return false;
  }

  // Never compares an app from before the change someone wants to look at.
  for (const { app, phone } of phones) {
    const since = Date.now();
    // oxlint-disable-next-line eslint/no-await-in-loop -- each build already uses every core
    await phone.build();
    say(`${app}: built in ${seconds(since)}`);
  }

  const artifacts = mkdtempSync(path.join(tmpdir(), "mobile-screens-"));
  const server = await screensServer();
  try {
    let same = true;
    /* oxlint-disable eslint/no-await-in-loop -- one device and one size of text at a time */
    for (const { app, id, phone } of phones) {
      const putBack = await phone.before(server);
      try {
        await phone.prepare(server);
        for (const size of SIZES) {
          await phone.text(size);
          const link = await server.link();
          same =
            (await look(
              { app, id, size },
              { artifacts, link, update: asked.update }
            )) && same;
        }
      } finally {
        for (const step of putBack) {
          // One that fails doesn't keep the others from being done, nor hides what went wrong before.
          await step().catch((error: unknown) => {
            say(`${app}: could not put a setting back. ${reason(error)}`);
          });
        }
      }
    }
    /* oxlint-enable eslint/no-await-in-loop */
    return same;
  } finally {
    await server.clean();
  }
};

const since = Date.now();
let passed = false;
try {
  passed = await main();
} catch (error) {
  say(reason(error));
}
say(`${passed ? "Done" : "FAILED"} in ${seconds(since)}`);
// The helpers hold a port open until the process ends.
process.exit(passed ? 0 : 1);
