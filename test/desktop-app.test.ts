// A company's own desktop app (docs/desktop-client.md): what a build with POPOS_APP takes from the company's folder,
// what it refuses, and PopOS as it was without one.
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { build } from "vite";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { checkBundles, desktopApp } from "../config/desktop-app";
import electronVite from "../electron.vite.config";

const ROOT = path.join(import.meta.dirname, "..");
const ACME = {
  appId: "com.acme.works.desktop",
  displayName: "Acme Works!",
  executable: "acme-works",
  name: "Acme Works",
  server: "https://agents.acme.example",
  shortName: "Acme",
};

let folder = "";

function write(app: unknown): void {
  writeFileSync(path.join(folder, "app.json"), JSON.stringify(app));
}

beforeEach(() => {
  folder = mkdtempSync(path.join(tmpdir(), "acme-app-"));
  copyFileSync(
    path.join(ROOT, "build/icon.png"),
    path.join(folder, "icon.png")
  );
  write(ACME);
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(folder, { force: true, recursive: true });
});

test("is Plik without a company's folder, on the server the build names", () => {
  const popos = desktopApp({});
  expect(popos.identity.appId).toBe("br.com.popcode.popos.desktop");
  expect(popos.product).toMatchObject({ displayName: "Plik", server: "" });
  const pointed = desktopApp({ POPOS_SERVER: "https://popos.example.com" });
  expect(pointed.identity).toStrictEqual(popos.identity);
  expect(pointed.product.server).toBe("https://popos.example.com");
  expect(() =>
    desktopApp({ POPOS_SERVER: "https://popos.example.com/os" })
  ).toThrow(/server must be/u);
});

test("takes the company's names, server and icon, and keeps the links the server writes", () => {
  const { icons, identity, product } = desktopApp({ POPOS_APP: folder });
  expect(identity).toStrictEqual({
    appId: "com.acme.works.desktop",
    executable: "acme-works",
    name: "Acme Works",
    scheme: "popos",
  });
  expect(product).toMatchObject({
    basedOn: { name: "Tucano" },
    displayName: "Acme Works!",
    server: "https://agents.acme.example",
    shortName: "Acme",
  });
  const icon = path.join(folder, "icon.png");
  expect(icons).toStrictEqual({
    app: icon,
    linux: icon,
    mac: icon,
    tray: icon,
  });
});

test("uses the company's picture for the tray when there is one", () => {
  copyFileSync(
    path.join(ROOT, "build/tray.png"),
    path.join(folder, "tray.png")
  );
  expect(desktopApp({ POPOS_APP: folder }).icons.tray).toBe(
    path.join(folder, "tray.png")
  );
});

test.each([
  ["PopOS's id", { appId: "br.com.popcode.popos.desktop" }, /appId belongs/u],
  ["Tucano's id", { appId: "dev.tucano.app" }, /appId belongs/u],
  ["PopOS's data folder", { name: "popos" }, /name belongs/u],
  [
    "the data folder of PopOS from the code",
    { name: "PopOS Dev" },
    /name belongs/u,
  ],
  ["the file of Plik on a Mac", { name: "Plik" }, /name belongs/u],
  ["PopOS's executable", { executable: "popos" }, /executable belongs/u],
  ["a name Windows keeps for a device", { name: "Nul" }, /name belongs/u],
  [
    "an executable Windows keeps",
    { executable: "com1" },
    /executable belongs/u,
  ],
  ["a name that leaves its folder", { name: "../PopOS" }, /name must be/u],
  [
    "an executable with a space",
    { executable: "acme works" },
    /executable must be/u,
  ],
  ["an id that isn't one", { appId: "acme" }, /appId must be/u],
  ["no server", { server: "" }, /server is missing/u],
  [
    "a server in a folder",
    { server: "https://acme.example/os" },
    /server must be/u,
  ],
  ["markup in the name", { displayName: "<b>Acme</b>" }, /displayName/u],
  [
    "a name with a hidden character",
    { displayName: "Acme\u3164" },
    /displayName has hidden characters \(U\+3164\)/u,
  ],
  ["another scheme", { scheme: "acme" }, /scheme is not a field/u],
])("refuses %s", (_what, change, reason) => {
  write({ ...ACME, ...change });
  expect(() => desktopApp({ POPOS_APP: folder })).toThrow(reason);
});

test("refuses a folder without app.json, and an icon that is missing, small or not a PNG", () => {
  const make = () => desktopApp({ POPOS_APP: folder });
  copyFileSync(
    path.join(ROOT, "build/tray.png"),
    path.join(folder, "icon.png")
  );
  expect(make).toThrow(/icon\.png must be square, 512 px or more/u);
  writeFileSync(path.join(folder, "icon.png"), "<svg/>");
  expect(make).toThrow(/icon\.png is not a PNG/u);
  rmSync(path.join(folder, "icon.png"));
  expect(make).toThrow(/icon\.png is missing/u);
  rmSync(path.join(folder, "app.json"));
  expect(make).toThrow(/app\.json is missing or is not JSON/u);
});

// electron-builder keeps the configuration it loaded, so each reading takes a process of its own.
test("names the packages after the company, as electron-builder reads it", () => {
  const read = `
    const { getConfig } = require("app-builder-lib/out/util/config/config.js");
    getConfig(process.cwd(), null, null).then((c) => console.log(JSON.stringify(c)));`;
  const config: unknown = JSON.parse(
    execFileSync(process.execPath, ["-e", read], {
      cwd: ROOT,
      encoding: "utf-8",
      env: { ...process.env, POPOS_APP: folder },
      timeout: 30_000,
    })
  );
  const icon = path.join(folder, "icon.png");
  expect(config).toMatchObject({
    appId: "com.acme.works.desktop",
    extraMetadata: { name: "acme-works", productName: "Acme Works" },
    linux: { executableName: "acme-works", icon },
    mac: {
      executableName: "Acme Works",
      extendInfo: { CFBundleDisplayName: "Acme Works!" },
      icon,
    },
    productName: "Acme Works",
    protocols: [{ name: "Acme Works!", schemes: ["popos"] }],
    win: { icon },
  });
  expect(config).toHaveProperty(
    "extraResources",
    expect.arrayContaining([
      expect.objectContaining({ from: icon, to: "icon.png" }),
      // Whoever gets the app gets its license and its credits.
      { from: "LICENSE", to: "LICENSE" },
      { from: "NOTICE", to: "NOTICE" },
    ])
  );
}, 40_000);

const repoFile = (file: string): string =>
  readFileSync(path.join(ROOT, file), "utf-8");

test("is looked for on a Mac by the name it is built with", () => {
  const { macFile } = desktopApp({});
  expect(repoFile("scripts/release.sh")).toContain(`\nAPP_NAME=${macFile}\n`);
  expect(repoFile("scripts/install-app.sh")).toContain(
    `/dist/mac-arm64/${macFile}.app"`
  );
  expect(repoFile("install.sh")).toContain(`"$TMP/app/${macFile}.app"`);
});

test("never publishes a company's app with PopOS's releases", () => {
  expect(() =>
    execFileSync("sh", ["scripts/release.sh"], {
      cwd: ROOT,
      env: { ...process.env, POPOS_APP: folder },
      stdio: "pipe",
      timeout: 30_000,
    })
  ).toThrow(/add --no-publish/u);
});

// The main process's names, bundled the way npm run build does it, into `outDir`.
async function bundle(outDir: string): Promise<string> {
  const entry = path.join(folder, "entry.ts");
  writeFileSync(
    entry,
    `export { IDENTITY } from ${JSON.stringify(path.join(ROOT, "src/shared/identity.ts"))};
     export { PRODUCT } from ${JSON.stringify(path.join(ROOT, "src/shared/product.ts"))};`
  );
  await build({
    build: {
      lib: { entry, fileName: () => "index.js", formats: ["es"] },
      minify: false,
      outDir,
    },
    configFile: false,
    logLevel: "silent",
    plugins: [electronVite.main?.plugins],
    root: folder,
  });
  return pathToFileURL(path.join(outDir, "index.js")).href;
}

test("bundles the company's identity and server, and PopOS's without a folder", async () => {
  const read = async (outDir: string): Promise<unknown> => {
    const bundled: unknown = await import(
      await bundle(path.join(folder, outDir))
    );
    return bundled;
  };
  vi.stubEnv("POPOS_SERVER", "");
  vi.stubEnv("POPOS_APP", folder);
  await expect(read("company")).resolves.toMatchObject({
    IDENTITY: { appId: "com.acme.works.desktop", name: "Acme Works" },
    PRODUCT: { displayName: "Acme Works!", server: ACME.server },
  });
  vi.stubEnv("POPOS_APP", "");
  await expect(read("popos")).resolves.toMatchObject({
    IDENTITY: { appId: "br.com.popcode.popos.desktop", name: "PopOS" },
    PRODUCT: { displayName: "Plik", server: "" },
  });
});

test("doesn't package one app's bundles as another", async () => {
  vi.stubEnv("POPOS_APP", folder);
  const outDir = path.join(folder, "out");
  await bundle(outDir);
  expect(() => {
    checkBundles(outDir, "com.acme.works.desktop");
  }).not.toThrow();
  for (const other of [
    "br.com.popcode.popos.desktop",
    "com.acme.works",
    "acme.works.desktop",
    "com.acme.works.desktop.beta",
  ]) {
    expect(() => {
      checkBundles(outDir, other);
    }).toThrow(/holds another app/u);
  }
});
