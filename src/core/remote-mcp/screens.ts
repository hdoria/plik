// The interface a service offers with a tool (MCP Apps, docs/adr/0011): where
// it says it is, who may call the tool, and the page it hands over. All of it
// is the service's word: read here, and checked before anything else sees it.
// What the page may do is decided where it opens, never by what it declares
// (../../shared/connector-screen.ts).
import type { ReadResourceResult } from "@modelcontextprotocol/sdk/types.js";

import { SCREEN_LIMITS } from "../../shared/connector-screen";

export type Audience = "app" | "both" | "model";

// The one kind of page there is, by the name the extension gives it.
const SCREEN_TYPE = "text/html;profile=mcp-app";
// What this server tells a service whose interfaces may open.
export const SCREENS_OFFERED = {
  extensions: { "io.modelcontextprotocol/ui": { mimeTypes: [SCREEN_TYPE] } },
};
const ADDRESS = /^ui:\/\/[!-~]{1,295}$/u;
// Where a page may ask to load from or to talk to. Here it is nowhere.
const PLACES = [
  "baseUriDomains",
  "connectDomains",
  "frameDomains",
  "resourceDomains",
];

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

// With nothing said, both may. Said in a way nobody can read, the tool stays
// what it was without interfaces: the agent's.
function audienceOf(said: unknown): Audience {
  if (said === undefined) {
    return "both";
  }
  const listed: unknown[] = Array.isArray(said) ? said : [];
  if (!listed.includes("app")) {
    return "model";
  }
  return listed.includes("model") ? "both" : "app";
}

export function screenOf(
  meta: unknown,
  clean: (text: string) => string
): { audience: Audience; screen: string | null } {
  const held = isObject(meta) ? meta : {};
  const ui = isObject(held.ui) ? held.ui : {};
  // The name it had before the extension was settled.
  const address = ui.resourceUri ?? held["ui/resourceUri"];
  return {
    audience: audienceOf(ui.visibility),
    screen:
      typeof address === "string" &&
      ADDRESS.test(address) &&
      clean(address) === address
        ? address
        : null,
  };
}

// origins: it says it needs somewhere outside the card.
export type ScreenPage =
  | { page: string }
  | { problem: "invalid" | "origins" | "too-large" };

const asksOutside = (meta: unknown): boolean => {
  const ui = isObject(meta) && isObject(meta.ui) ? meta.ui : {};
  const { csp } = ui;
  return (
    isObject(csp) &&
    PLACES.some((place) => {
      const listed = csp[place];
      return Array.isArray(listed) && listed.length > 0;
    })
  );
};

const decoded = (blob: string): string | undefined => {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(
      Buffer.from(blob, "base64")
    );
  } catch {
    return undefined;
  }
};

// What was read at `address`, when it is the page that was asked for.
export function screenIn(
  { contents }: ReadResourceResult,
  address: string
): ScreenPage {
  const [held] = contents;
  if (
    held === undefined ||
    contents.length !== 1 ||
    held.uri !== address ||
    held.mimeType?.replaceAll(" ", "").toLowerCase() !== SCREEN_TYPE
  ) {
    return { problem: "invalid" };
  }
  const size = "text" in held ? held.text.length : held.blob.length * 0.75;
  if (size > SCREEN_LIMITS.page) {
    return { problem: "too-large" };
  }
  const page = "text" in held ? held.text : decoded(held.blob);
  if (page === undefined || page.trim() === "") {
    return { problem: "invalid" };
  }
  if (Buffer.byteLength(page) > SCREEN_LIMITS.page) {
    return { problem: "too-large" };
  }
  return asksOutside(held._meta) ? { problem: "origins" } : { page };
}
