// Which desktop app a build makes: PopOS, or a company's own when POPOS_APP names a folder with its app.json and
// icon.png (docs/desktop-client.md). The folder stays out of this repository, which is public. Both halves of a
// build read it from here, the bundles (electron.vite.config.ts) and the packages (electron-builder.product.ts), so
// they never disagree on whose app it is.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { parseProduct, ProductManifestError } from "../src/shared/product";
import type { ProductManifest } from "../src/shared/product";
import popos from "./identity.json" with { type: "json" };
import product from "./product.json" with { type: "json" };

interface DesktopApp {
  icons: { app: string; linux: string; mac: string; tray: string };
  identity: typeof popos;
  product: ProductManifest;
}

// What the system tells apps apart by. An app that took PopOS's or Tucano's would open on that app's servers and keys.
const RULES = {
  appId: {
    pattern: /^[a-z][a-z0-9-]*(?:\.[a-z0-9][a-z0-9-]*){2,}$/u,
    shape: "lowercase and like com.example.app.desktop",
    taken: /^(?:br\.com\.popcode\.popos|dev\.tucano)(?:\.|$)/u,
  },
  executable: {
    pattern: /^[a-z][a-z0-9-]{1,29}$/u,
    shape: "2 to 30 lowercase letters, digits and -",
    taken: /^(?:popos|tucano)$/u,
  },
  name: {
    pattern: /^[A-Za-z0-9](?:[A-Za-z0-9 -]{0,38}[A-Za-z0-9])?$/u,
    shape: "up to 40 letters, digits, spaces and -, with no accents",
    taken: /^(?:popos|tucano)(?: dev)?$/iu,
  },
};

const FIELDS = new Set([
  ...Object.keys(RULES),
  "displayName",
  "server",
  "shortName",
]);

const PNG_SIGNATURE = "89504e470d0a1a0a";
const SMALLEST_ICON = 512;

function iconProblem(file: string): string | undefined {
  if (!existsSync(file)) {
    return "icon.png is missing";
  }
  const head = readFileSync(file).subarray(0, 24);
  if (
    head.length < 24 ||
    head.subarray(0, 8).toString("hex") !== PNG_SIGNATURE
  ) {
    return "icon.png is not a PNG";
  }
  const width = head.readUInt32BE(16);
  return width === head.readUInt32BE(20) && width >= SMALLEST_ICON
    ? undefined
    : `icon.png must be square, ${SMALLEST_ICON} px or more`;
}

function readFields(file: string): Map<string, unknown> {
  let app: unknown = null;
  try {
    app = JSON.parse(readFileSync(file, "utf-8"));
  } catch {
    throw new Error(`POPOS_APP: ${file} is missing or is not JSON`);
  }
  return new Map(Object.entries(app ?? {}));
}

// PopOS's manifest with the company's names and server. What is wrong with them joins `problems`.
function shownNames(
  fields: Map<string, unknown>,
  problems: string[]
): ProductManifest | undefined {
  try {
    return parseProduct({
      ...product,
      displayName: fields.get("displayName"),
      server: fields.get("server"),
      shortName: fields.get("shortName"),
    });
  } catch (error) {
    if (!(error instanceof ProductManifestError)) {
      throw error;
    }
    problems.push(...error.problems);
    return undefined;
  }
}

function companyApp(folder: string): DesktopApp {
  const fields = readFields(path.join(folder, "app.json"));
  const problems = [...fields.keys()]
    .filter((key) => !FIELDS.has(key))
    .map((key) => `${key} is not a field of app.json`);

  const own = (field: keyof typeof RULES): string => {
    const value = fields.get(field);
    const rule = RULES[field];
    if (typeof value !== "string" || !rule.pattern.test(value)) {
      problems.push(`${field} must be ${rule.shape}`);
      return "";
    }
    if (rule.taken.test(value)) {
      problems.push(`${field} belongs to PopOS or Tucano`);
    }
    return value;
  };
  const identity = {
    appId: own("appId"),
    executable: own("executable"),
    name: own("name"),
    // The links keep PopOS's: the server writes them, and it doesn't know which app a person has.
    scheme: popos.scheme,
  };

  const icon = path.join(folder, "icon.png");
  const tray = path.join(folder, "tray.png");
  const unusable = iconProblem(icon);
  if (unusable !== undefined) {
    problems.push(unusable);
  }
  if ((fields.get("server") ?? "") === "") {
    problems.push("server is missing");
  }
  const shown = shownNames(fields, problems);
  if (shown === undefined || problems.length > 0) {
    throw new Error(`POPOS_APP: ${folder}: ${problems.join("; ")}`);
  }
  return {
    icons: {
      app: icon,
      linux: icon,
      mac: icon,
      tray: existsSync(tray) ? tray : icon,
    },
    identity,
    product: shown,
  };
}

// POPOS_SERVER alone makes PopOS open on that server.
export function desktopApp(env: NodeJS.ProcessEnv = process.env): DesktopApp {
  const { POPOS_APP: folder = "", POPOS_SERVER: server = "" } = env;
  const app =
    folder === ""
      ? {
          icons: {
            app: "build/icon.png",
            linux: "build/icons",
            mac: "build/icon.icns",
            tray: "build/tray.png",
          },
          identity: popos,
          product: parseProduct(product),
        }
      : companyApp(path.resolve(folder));
  return server === ""
    ? app
    : { ...app, product: parseProduct({ ...app.product, server }) };
}
