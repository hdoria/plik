// What a server calls itself, read before anything of its link is used, for the
// person to say whether to connect to it (servers.ts agreed). It is anyone's
// server until then: the request says nothing but the address, and what comes
// back is only ever a short name, shown as the server's own words. Nothing here
// knows Electron, so a test can ask a real server.
import { displayNameProblem } from "../shared/product";

// The question waits for this, and nothing goes on coming after it. A server on
// the internet takes some 200 ms.
const LIMIT = 1000;
// The public brand (docs/branding.md) is some 500 bytes.
const MOST = 16 * 1024;
const JSON_TYPE = /^application\/json\s*(?:;|$)/iu;
// Nothing shows where these are, so they would hide what is written around them.
const UNSEEN = /\p{Default_Ignorable_Code_Point}/u;
// It would pass for the address that the question is about. \uA4F8 is a letter
// drawn as a dot, and a loose accent after a dot hides neither.
const LIKE_AN_ADDRESS = /[.,·\uA4F8]\p{L}{2,}|\d(?:\.\d+){3}/u;

async function textOf(
  body: ReadableStream<Uint8Array>
): Promise<string | undefined> {
  const decoder = new TextDecoder();
  let size = 0;
  let text = "";
  // Counted as it comes: a server can say one size and send another.
  for await (const part of body) {
    size += part.byteLength;
    if (size > MOST) {
      return undefined;
    }
    text += decoder.decode(part, { stream: true });
  }
  return text + decoder.decode();
}

// Only a company's own brand: the product's name tells no server from another.
function nameIn(brand: unknown): string | undefined {
  if (
    typeof brand !== "object" ||
    brand === null ||
    !("custom" in brand && "name" in brand) ||
    brand.custom !== true
  ) {
    return undefined;
  }
  const { name } = brand;
  return typeof name === "string" &&
    displayNameProblem(name, "name", 40) === undefined &&
    !UNSEEN.test(name) &&
    !LIKE_AN_ADDRESS.test(name.replaceAll(/\p{M}/gu, ""))
    ? name
    : undefined;
}

// Unset, whatever the reason: the question then has the address alone.
export async function saidName(origin: string): Promise<string | undefined> {
  try {
    const answer = await fetch(`${origin}/brand.json`, {
      headers: { accept: "application/json" },
      redirect: "manual",
      signal: AbortSignal.timeout(LIMIT),
    });
    const isJson = JSON_TYPE.test(answer.headers.get("content-type") ?? "");
    if (answer.status !== 200 || !isJson || answer.body === null) {
      return undefined;
    }
    const text = await textOf(answer.body);
    return text === undefined ? undefined : nameIn(JSON.parse(text));
  } catch {
    return undefined;
  }
}
