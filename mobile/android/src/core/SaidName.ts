// What a server calls itself, for the person to say whether to connect to it by a link that came from outside
// (LinkDesk.ts). It is anyone's server until then: the request says nothing but the address, and what comes back is only
// ever a short name, shown as the server's own words. The desktop app (src/main/said-name.ts) and the iPhone's core
// (SaidName.swift) do the same, and the three are held to mobile/said-name-cases.json.
import { brandName } from "./Brand";
import { Http } from "./Http";
import { at, obj, parseJSON } from "./Models";

/** The question waits for this, in milliseconds. A server on the internet takes some 200. */
const LIMIT = 1000;
/** The public brand (docs/branding.md) is some 500 bytes. */
const MOST = 16 * 1024;
const JSON_TYPE = /^application\/json\s*(?:;|$)/iu;
/**
 * It would pass for the address that the question is about. \uA4F8 is a letter drawn as a dot, and a loose accent after a
 * dot hides neither.
 */
const LIKE_AN_ADDRESS = /[.,·\uA4F8]\p{L}{2,}|\d(?:\.\d+){3}/u;

/** This value as a name to put in the question, or null when it isn't one or reads like an address. */
export const nameToAsk = (value: unknown): string | null => {
  const name = brandName(value);
  return name === null || LIKE_AN_ADDRESS.test(name.replaceAll(/\p{M}/gu, ""))
    ? null
    : name;
};

/**
 * The name of the company that this server says it is. Null, whatever the reason: there is nothing to ask about it. The
 * product's own name tells no server from another, so it isn't one.
 */
export const saidName = async (
  origin: string,
  { http = Http.default, limit = LIMIT }: { http?: Http; limit?: number } = {}
): Promise<string | null> => {
  try {
    const { status, text, type } = await http.request({
      credentials: "omit",
      headers: { Accept: "application/json" },
      most: MOST,
      redirect: "manual",
      timeout: limit,
      url: `${origin}/brand.json`,
    });
    if (status !== 200 || !JSON_TYPE.test(type ?? "")) {
      return null;
    }
    const brand = obj(parseJSON(text));
    return at(brand, "custom") === true ? nameToAsk(at(brand, "name")) : null;
  } catch {
    return null;
  }
};
