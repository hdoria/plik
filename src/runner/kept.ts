// The addresses that what runs in a box is kept from (way-out.ts), besides the
// ones that aren't of the internet.
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

import { family } from "../shared/public-address.ts";
import { Names } from "./names.ts";
import type { Address } from "./names.ts";
import type { Range } from "./out-protocol.ts";

// For how long what was found is used again. The server may move at any time, and
// a script that connects as fast as it can would otherwise ask the name servers
// hundreds of times a second, which some answer by refusing to.
const AGAIN_MS = 1000;

// How whoever runs the link says that there are none. Written out, so that
// nobody leaves them out without a thought.
const NONE = "none";

// "203.0.113.7, 2001:db8::/32", as whoever runs the link writes them, or
// "none". Undefined: nothing is there, or one of them isn't an address.
export function rangesOf(text: string): Range[] | undefined {
  const written = text.split(/[\s,]+/u).filter(Boolean);
  if (written.length === 0) {
    return undefined;
  }
  if (written.length === 1 && written[0] === NONE) {
    return [];
  }
  const ranges: Range[] = [];
  for (const one of written) {
    const [net = "", bits, more] = one.split("/");
    const most = isIP(net) === 6 ? 128 : 32;
    const size = bits === undefined ? most : Number(bits);
    const whole = bits === undefined || /^\d{1,3}$/u.test(bits);
    if (isIP(net) === 0 || !whole || size > most || more !== undefined) {
      return undefined;
    }
    ranges.push([net, size]);
  }
  return ranges;
}

const isUnknown = (error: unknown): boolean =>
  error instanceof Error && "code" in error && error.code === "ENOTFOUND";

const system = async (host: string): Promise<Address[]> =>
  await lookup(host, { all: true });

// A name may be written with the dot at its end, and leads to the same place.
export const plainName = (name: string): string =>
  name.toLowerCase().replace(/\.$/u, "");

export interface KeptFrom {
  // As plainName writes them.
  names: ReadonlySet<string>;
  ranges: Range[];
}

// What a name leads to. system: undefined when nobody knows it.
interface Found {
  asSite: Address[];
  system: Address[] | undefined;
}

// The server's machine may have more behind its address than what it shows to
// the internet, and so may the link's own. Its names are looked up in both ways
// there are, by one lookup at a time for each: as the link itself does to call
// the server, and as it does for a site. The two may differ, since only the
// first reads the machine's own list of names (/etc/hosts).
export class Kept {
  private readonly found = new Map<string, Promise<Found>>();
  private readonly o: {
    // By whom the link calls the server. Without its address nothing goes out.
    own: string;
    ranges: Range[];
    // For tests: who looks up, in each way.
    asSite?: ((host: string) => Promise<Address[] | "unable">) | undefined;
    lookup?: ((host: string) => Promise<Address[]>) | undefined;
  };
  // What the name servers last said of each, for when they can't tell.
  private readonly last = new Map<string, Address[]>();
  private readonly sites = new Names();

  constructor(o: Kept["o"]) {
    this.o = o;
  }

  // server: what people call it, when it says so. A name nobody knows here
  // leads nowhere.
  async list(server?: string): Promise<KeptFrom> {
    const { own, ranges } = this.o;
    const names = [own, ...(server === undefined ? [] : [server])];
    const found = await Promise.all(
      names.map(async (name) => await this.of(name))
    );
    if (found[0]?.system === undefined) {
      throw new Error("Nobody knows the server's name");
    }
    const all = found
      .flatMap(({ asSite, system: known = [] }) => [...known, ...asSite])
      .map(({ address }): Range => [
        address,
        family(address) === "ipv6" ? 128 : 32,
      ]);
    return {
      names: new Set(names.map(plainName)),
      ranges: [...ranges, ...all],
    };
  }

  private async look(name: string): Promise<Found> {
    const asSite = this.o.asSite ?? this.sites.all;
    const [known, found] = await Promise.allSettled([
      (this.o.lookup ?? system)(name),
      isIP(name) === 0 ? asSite(name) : [],
    ]);
    if (known.status === "rejected" && !isUnknown(known.reason)) {
      throw known.reason;
    }
    if (found.status === "rejected") {
      throw found.reason;
    }
    const own = known.status === "fulfilled" ? known.value : undefined;
    if (found.value !== "unable") {
      this.last.set(name, found.value);
    }
    // The machine's own list may give another address than the internet knows,
    // so without a word of the name servers it takes the ones that were named.
    const asSiteToo =
      this.last.get(name) ?? (this.o.ranges.length > 0 ? [] : undefined);
    if (
      asSiteToo === undefined ||
      (found.value === "unable" && own === undefined)
    ) {
      throw new Error("Nobody can tell where the server's name leads");
    }
    return { asSite: asSiteToo, system: own };
  }

  private async of(name: string): Promise<Found> {
    const before = this.found.get(name);
    if (before !== undefined) {
      return await before;
    }
    const now = this.look(name);
    this.found.set(name, now);
    try {
      return await now;
    } finally {
      const again = setTimeout(() => {
        this.found.delete(name);
      }, AGAIN_MS);
      again.unref();
    }
  }
}
