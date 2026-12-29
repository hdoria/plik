// What a program says on the bus of a desktop's windows, as the bus carries it
// (src/runner/desk/bus-wire.ts only reads it).
import { ANSWER } from "../../src/runner/desk/bus-wire.ts";

const LARGE = new Set(["(", "{", "d", "t", "x"]);
const alignOf = (type: string): number => {
  const [first = ""] = type;
  if (LARGE.has(first)) {
    return 8;
  }
  return ["g", "v", "y"].includes(first) ? 1 : 4;
};

const typesIn = (types: string): string[] => {
  const all: string[] = [];
  let depth = 0;
  let one = "";
  for (const letter of types) {
    one += letter;
    depth += "({".includes(letter) ? 1 : 0;
    depth -= ")}".includes(letter) ? 1 : 0;
    if (depth === 0 && letter !== "a") {
      all.push(one);
      one = "";
    }
  }
  return all;
};

const listOf = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

class Written {
  private readonly parts: Buffer[] = [];
  size = 0;

  all(types: string, body: unknown): this {
    const values = listOf(body);
    for (const [nth, type] of typesIn(types).entries()) {
      this.one(type, values[nth]);
    }
    return this;
  }

  bytes(): Buffer {
    return Buffer.concat(this.parts);
  }

  to(align: number): void {
    this.push(Buffer.alloc((align - (this.size % align)) % align));
  }

  private four(v: number): Buffer {
    const four = Buffer.alloc(4);
    four.writeInt32LE(Math.trunc(v) > 0x7f_ff_ff_ff ? v - 2 ** 32 : v);
    this.push(four);
    return four;
  }

  private one(type: string, v: unknown): void {
    this.to(alignOf(type));
    const [first] = type;
    if (first === "a") {
      const size = this.four(0);
      this.to(alignOf(type.slice(1)));
      const from = this.size;
      for (const each of listOf(v)) {
        this.one(type.slice(1), each);
      }
      size.writeUInt32LE(this.size - from);
    } else if (first === "(" || first === "{") {
      this.all(type.slice(1, -1), v);
    } else if (first === "v") {
      const [of, inside] = listOf(v);
      this.said(String(of), 1);
      this.one(String(of), inside);
    } else if (first === "g") {
      this.said(String(v), 1);
    } else if (first === "s" || first === "o") {
      this.said(String(v), 4);
    } else if (first === "y") {
      this.push(Buffer.from([Number(v)]));
    } else {
      this.four(Number(v));
    }
  }

  private push(part: Buffer): void {
    this.parts.push(part);
    this.size += part.length;
  }

  private said(v: string, size: 1 | 4): void {
    const said = Buffer.from(v);
    if (size === 4) {
      this.four(said.length);
    } else {
      this.push(Buffer.from([said.length]));
    }
    this.push(Buffer.concat([said, Buffer.alloc(1)]));
  }
}

// The answer to the call with that number, or another type of message.
export const busAnswer = (
  serial: number,
  types = "",
  body: unknown = [],
  type = ANSWER
): Buffer => {
  const inside = new Written().all(types, body).bytes();
  const fields = [
    [5, ["u", serial]],
    ...(types === "" ? [] : [[8, ["g", types]]]),
  ];
  const head = new Written().all("yyyyuua(yv)", [
    "l".codePointAt(0),
    type,
    0,
    1,
    inside.length,
    1,
    fields,
  ]);
  head.to(8);
  return Buffer.concat([head.bytes(), inside]);
};
