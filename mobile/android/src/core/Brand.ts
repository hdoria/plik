// The name of the product as the company of each server set it (GET /brand.json, docs/branding.md), for the app's words
// to say, and who answers the people of that server (Contact.ts). A name comes from outside: only what the page of the
// server takes is taken here (src/shared/product.ts), and it is only ever drawn as text. The iPhone's core does the same
// (Brand.swift).
import { sameContact, serverContact } from "./Contact";
import type { Contact } from "./Contact";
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

/** What a server says of itself. */
export interface Said {
  readonly name: string;
  readonly contact: Contact;
}

/** As the page reads it: an answer with no name that can be used isn't a brand, whatever else it has. */
const saidIn = (text: string): Said | null => {
  if (text.length > MOST) {
    return null;
  }
  try {
    const said: Value = parseJSON(text);
    const name = brandName(at(obj(said), "name"));
    return name === null ? null : { contact: serverContact(said), name };
  } catch {
    return null;
  }
};

/**
 * What this server says. Null: nothing that can be used, or nothing came in time. It goes without this phone's key, and
 * stays at the server's address.
 */
export const readBrand = async (
  origin: string,
  {
    http = Http.default,
    patience = PATIENCE,
  }: { http?: Http; patience?: number } = {}
): Promise<Said | null> => {
  try {
    const { status, text } = await http.request({
      headers: { Accept: "application/json" },
      redirect: "manual",
      timeout: patience,
      url: `${origin.replace(/\/+$/u, "")}/brand.json`,
    });
    return status === 200 ? saidIn(text) : null;
  } catch {
    return null;
  }
};

/** What is known of a server here: its name may be missing, or not be one. A null contact: it never answered. */
export interface Known {
  readonly name: string | null;
  readonly contact: Contact | null;
}
const NOTHING: Known = { contact: null, name: null };

/** Where the last answer of each server is written on this phone. A null takes it out. */
export interface KeptBrands {
  read: (server: string) => Known;
  write: (server: string, said: Said | null) => void;
}

/**
 * The name the app's words say: that of the server that is open, and the product's with none open or with none known. And
 * who answers on that server, which is never said of another.
 */
export class BrandNames {
  private open: string | null = null;
  private known: Known = NOTHING;
  /** Goes up when a server opens or closes: what was asked before then no longer counts. */
  private turn = 0;
  private readonly listeners = new Set<() => void>();

  constructor(
    readonly product: string,
    private readonly kept: KeptBrands
  ) {}

  get name(): string {
    return this.known.name ?? this.product;
  }

  /** By the last answer of this server, while it is the one open. Null: it never answered, or it isn't. */
  contactOf(server: string): Contact | null {
    return this.open === server ? this.known.contact : null;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** From now on it is this server's, by the last answer it gave here. */
  opened(server: string): void {
    this.turn += 1;
    const { name, contact } = this.kept.read(server);
    this.say(server, { contact, name: brandName(name) });
  }

  /** Out of that server, unless another one already opened. */
  left(server: string): void {
    if (this.open !== server) {
      return;
    }
    this.turn += 1;
    this.say(null, NOTHING);
  }

  /** This phone's access to it ended: nothing of it stays, nor comes back with an answer on its way. */
  erase(server: string): void {
    this.kept.write(server, null);
    if (this.open === server) {
      this.turn += 1;
      this.say(server, NOTHING);
    }
  }

  /**
   * Asks the server that just came up what it is called and who answers there. Without an answer the last one stays, and
   * an answer takes its place whole: a contact it no longer gives goes.
   */
  async renew(server: string, read: () => Promise<Said | null>): Promise<void> {
    this.opened(server);
    const mine = this.turn;
    const said = await read();
    if (said === null || mine !== this.turn) {
      return;
    }
    this.kept.write(server, said);
    this.say(server, said);
  }

  private say(server: string | null, known: Known): void {
    // The same contact of another server is not the same: it was theirs, and now it is this one's.
    const isSame =
      known.name === this.known.name &&
      sameContact(known.contact, this.known.contact) &&
      (server === this.open || known.contact === null);
    this.open = server;
    if (isSame) {
      return;
    }
    this.known = known;
    for (const listener of this.listeners) {
      listener();
    }
  }
}
