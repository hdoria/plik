// The messages of the bus the desktop's programs say their windows on (bus.ts):
// D-Bus, as much of it as asking takes. Whoever answers is a program that a file
// may have taken over, so nothing is read past the end of its message, and what
// it says of its own size is counted.
export const BUS_LIMITS = {
  // Of what is inside what.
  depth: 16,
  // Bytes of one message.
  message: 512 * 1024,
  // Things in one message.
  things: 20_000,
} as const;

// Its first letter is its type there.
export type Word = ["i" | "u", number] | ["s", string];

export interface Call {
  interface: string;
  member: string;
  path: string;
  to: string;
  words?: readonly Word[];
}

const FIXED = 16;
const EIGHT = 8;
const CALL = 1;
export const ANSWER = 2;
export const REFUSAL = 3;
// The fields of a message's head that are read or written.
const FIELD = {
  interface: 2,
  member: 3,
  path: 1,
  reply: 5,
  signature: 8,
  to: 6,
} as const;

const padded = (at: number, to: number): number => Math.ceil(at / to) * to;
const number = (v: number, signed = false): Buffer => {
  const four = Buffer.alloc(4);
  if (signed) {
    four.writeInt32LE(v);
  } else {
    four.writeUInt32LE(v);
  }
  return four;
};
const text = (v: string): Buffer => {
  const said = Buffer.from(v);
  return Buffer.concat([number(said.length), said, Buffer.alloc(1)]);
};
const signature = (v: string): Buffer =>
  Buffer.concat([Buffer.from([v.length]), Buffer.from(v), Buffer.alloc(1)]);

// Each part begins where its type may.
const together = (parts: readonly (readonly [number, Buffer])[]): Buffer => {
  const all: Buffer[] = [];
  let at = 0;
  for (const [to, part] of parts) {
    const gap = padded(at, to) - at;
    all.push(Buffer.alloc(gap), part);
    at += gap + part.length;
  }
  return Buffer.concat(all);
};

const field = (code: number, type: string, v: Buffer): [number, Buffer] => [
  EIGHT,
  together([
    [1, Buffer.concat([Buffer.from([code]), signature(type)])],
    [type === "g" ? 1 : 4, v],
  ]),
];

export function callOf(
  { interface: of, member, path, to, words = [] }: Call,
  serial: number
): Buffer {
  const body = together(
    words.map(([type, v]) => [
      4,
      typeof v === "string" ? text(v) : number(v, type === "i"),
    ])
  );
  const fields = together([
    field(FIELD.path, "o", text(path)),
    field(FIELD.interface, "s", text(of)),
    field(FIELD.member, "s", text(member)),
    field(FIELD.to, "s", text(to)),
    ...(words.length === 0
      ? []
      : [
          field(
            FIELD.signature,
            "g",
            signature(words.map(([type]) => type).join(""))
          ),
        ]),
  ]);
  const head = Buffer.concat([
    Buffer.from(["l".codePointAt(0) ?? 0, CALL, 0, 1]),
    number(body.length),
    number(serial),
    number(fields.length),
    fields,
  ]);
  return Buffer.concat([
    head,
    Buffer.alloc(padded(head.length, EIGHT) - head.length),
    body,
  ]);
}

const ALIGN: Readonly<Record<string, number>> = {
  "(": 8,
  a: 4,
  b: 4,
  d: 8,
  g: 1,
  h: 4,
  i: 4,
  n: 2,
  o: 4,
  q: 2,
  s: 4,
  t: 8,
  u: 4,
  v: 1,
  x: 8,
  y: 1,
  "{": 8,
};

const wrong = (): never => {
  throw new Error("Not a message of the bus");
};

// The first whole type of these, and what comes after it.
function firstOf(types: string, depth = 0): [string, string] {
  if (depth > BUS_LIMITS.depth) {
    return wrong();
  }
  const [first = ""] = types;
  if (first === "a") {
    const [of] = firstOf(types.slice(1), depth + 1);
    return [`a${of}`, types.slice(1 + of.length)];
  }
  const end = { "(": ")", "{": "}" }[first];
  if (end === undefined) {
    return first in ALIGN ? [first, types.slice(1)] : wrong();
  }
  let at = 1;
  while (types[at] !== end) {
    const [one] = firstOf(types.slice(at), depth + 1);
    at += one.length;
  }
  return [types.slice(0, at + 1), types.slice(at + 1)];
}

// What the types say is there, from where it begins in the message.
class Body {
  private at: number;
  private readonly bytes: Buffer;
  private things = 0;

  constructor(bytes: Buffer, at: number) {
    this.at = at;
    this.bytes = bytes;
  }

  all(types: string, depth = 0): unknown[] {
    const found: unknown[] = [];
    let rest = types;
    while (rest !== "") {
      const [first, after] = firstOf(rest);
      found.push(this.one(first, depth));
      rest = after;
    }
    return found;
  }

  private one(type: string, depth: number): unknown {
    this.things += 1;
    if (depth > BUS_LIMITS.depth || this.things > BUS_LIMITS.things) {
      return wrong();
    }
    const [first = ""] = type;
    this.at = padded(this.at, ALIGN[first] ?? 1);
    if (first === "a") {
      return this.many(type.slice(1), depth + 1);
    }
    if (first === "(" || first === "{") {
      return this.all(type.slice(1, -1), depth + 1);
    }
    if (first === "v") {
      const of = this.said(this.take(1).readUInt8());
      const [only, more] = firstOf(of);
      return more === "" ? this.one(only, depth + 1) : wrong();
    }
    return this.simple(first);
  }

  private simple(type: string): unknown {
    switch (type) {
      case "b":
      case "h":
      case "u": {
        return this.take(4).readUInt32LE();
      }
      case "d": {
        return this.take(8).readDoubleLE();
      }
      case "g": {
        return this.said(this.take(1).readUInt8());
      }
      case "i": {
        return this.take(4).readInt32LE();
      }
      case "n": {
        return this.take(2).readInt16LE();
      }
      case "q": {
        return this.take(2).readUInt16LE();
      }
      case "t": {
        return this.take(8).readBigUInt64LE();
      }
      case "x": {
        return this.take(8).readBigInt64LE();
      }
      case "y": {
        return this.take(1).readUInt8();
      }
      default: {
        return this.said(this.take(4).readUInt32LE());
      }
    }
  }

  private many(of: string, depth: number): unknown[] {
    const size = this.take(4).readUInt32LE();
    this.at = padded(this.at, ALIGN[of[0] ?? ""] ?? 1);
    const end = this.at + size;
    if (end > this.bytes.length) {
      return wrong();
    }
    const found: unknown[] = [];
    while (this.at < end) {
      found.push(this.one(of, depth));
    }
    return this.at === end ? found : wrong();
  }

  private said(length: number): string {
    const said = this.take(length).toString();
    this.take(1);
    return said;
  }

  private take(length: number): Buffer {
    const from = this.at;
    this.at += length;
    return this.at > this.bytes.length
      ? wrong()
      : this.bytes.subarray(from, this.at);
  }
}

export interface Heard {
  body: () => unknown[];
  // The call it answers.
  reply: number | undefined;
  type: number;
}

// How long the first message of these bytes is. Undefined: not enough of it is
// there to say. Throws when it is too long, or isn't one.
export function sizeOf(bytes: Buffer): number | undefined {
  if (bytes.length < FIXED) {
    return undefined;
  }
  if (bytes.toString("latin1", 0, 1) !== "l" || bytes[3] !== 1) {
    return wrong();
  }
  const size =
    padded(FIXED + bytes.readUInt32LE(12), EIGHT) + bytes.readUInt32LE(4);
  return size > BUS_LIMITS.message ? wrong() : size;
}

export function heardIn(message: Buffer): Heard {
  const from = padded(FIXED + message.readUInt32LE(12), EIGHT);
  const [fields] = new Body(message.subarray(0, from), 12).all("a(yv)");
  const had = new Map<unknown, unknown>(
    Array.isArray(fields)
      ? fields.map((one: unknown): [unknown, unknown] =>
          Array.isArray(one) ? [one[0], one[1]] : wrong()
        )
      : []
  );
  const reply = had.get(FIELD.reply);
  const types = had.get(FIELD.signature) ?? "";
  return {
    // Only of what is waited for.
    body: () =>
      typeof types === "string"
        ? new Body(message.subarray(from), 0).all(types)
        : wrong(),
    reply: typeof reply === "number" ? reply : undefined,
    type: message[1] ?? 0,
  };
}
