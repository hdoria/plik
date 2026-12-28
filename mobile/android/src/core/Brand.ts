// The name of the product as the company of each server set it (GET /brand.json, docs/branding.md), for the app's words
// to say. A name comes from outside: only what the page of the server takes is taken here (src/shared/product.ts), and it
// is only ever drawn as text. The iPhone's core does the same (Brand.swift).
import { Http } from "./Http";
import { at, obj, parseJSON } from "./Models";
import type { JSON as Value } from "./Models";

const LONGEST = 40;
/** The whole answer of a server is about 1 KB. More than this isn't one. */
const MOST = 64 * 1024;
const PATIENCE = 10_000;
/**
 * Letters, digits, spaces and plain punctuation: nothing that turns a line around or hides itself. Unicode counts some of
 * what is drawn as nothing as a letter or an accent (U+3164, U+034F), and an older server still takes it.
 */
const READABLE =
  /^(?!.*[\u2D7F\u{1107F}\u{16FE4}\p{Default_Ignorable_Code_Point}\u{13441}\u{13442}])[\p{L}\p{N}][\p{L}\p{M}\p{N} .,&'’()+!·_-]*$/u;

/** This value as a name, or null when the page wouldn't take it either. */
export const brandName = (value: unknown): string | null =>
  typeof value === "string" &&
  value === value.trim() &&
  [...value].length <= LONGEST &&
  READABLE.test(value)
    ? value
    : null;

const nameIn = (text: string): string | null => {
  if (text.length > MOST) {
    return null;
  }
  try {
    const said: Value = parseJSON(text);
    return brandName(at(obj(said), "name"));
  } catch {
    return null;
  }
};

/**
 * The name this server says. Null: it said none that can be used, or nothing came in time. It goes without this phone's
 * key, and stays at the server's address.
 */
export const readBrandName = async (
  origin: string,
  {
    http = Http.default,
    patience = PATIENCE,
  }: { http?: Http; patience?: number } = {}
): Promise<string | null> => {
  try {
    const { status, text } = await http.request({
      headers: { Accept: "application/json" },
      redirect: "manual",
      timeout: patience,
      url: `${origin.replace(/\/+$/u, "")}/brand.json`,
    });
    return status === 200 ? nameIn(text) : null;
  } catch {
    return null;
  }
};

/** Where the last name of each server is written on this phone. A null takes it out. */
export interface KeptNames {
  read: (server: string) => string | null;
  write: (server: string, name: string | null) => void;
}

/** The name the app's words say: that of the server that is open, and the product's with none open or with none known. */
export class BrandNames {
  private open: string | null = null;
  private known: string | null = null;
  /** Goes up when a server opens or closes: what was asked before then no longer counts. */
  private turn = 0;
  private readonly listeners = new Set<() => void>();

  constructor(
    readonly product: string,
    private readonly kept: KeptNames
  ) {}

  get name(): string {
    return this.known ?? this.product;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** From now on it is this server's, by the last name it said here. */
  opened(server: string): void {
    this.turn += 1;
    this.open = server;
    this.say(brandName(this.kept.read(server)));
  }

  /** Out of that server, unless another one already opened. */
  left(server: string): void {
    if (this.open !== server) {
      return;
    }
    this.turn += 1;
    this.open = null;
    this.say(null);
  }

  /** This phone's access to it ended: nothing of it stays, nor comes back with an answer on its way. */
  erase(server: string): void {
    this.kept.write(server, null);
    if (this.open === server) {
      this.turn += 1;
      this.say(null);
    }
  }

  /** Asks the server that just came up what it is called. Without an answer the last name stays. */
  async renew(
    server: string,
    read: () => Promise<string | null>
  ): Promise<void> {
    this.opened(server);
    const mine = this.turn;
    const name = await read();
    if (name === null || mine !== this.turn) {
      return;
    }
    this.kept.write(server, name);
    this.say(name);
  }

  private say(name: string | null): void {
    if (name === this.known) {
      return;
    }
    this.known = name;
    for (const listener of this.listeners) {
      listener();
    }
  }
}
