// A long message as its opening and its end (src/core/message-ends.ts), alone and in what the AI that picks who
// answers is asked (src/core/postgres/agent-choice.ts).
import { describe, expect, it } from "vitest";

import { opensAndEnds } from "../src/core/message-ends";
import { choiceRequest } from "../src/core/postgres/agent-choice";

const x = "x".repeat(10);
const y = "y".repeat(10);

describe("a long message as its opening and its end", () => {
  // Of 25, the mark takes 5 and each side has 10.
  it.each([
    [`${x.slice(2)}😀 and so on ${y}`, `${x.slice(2)}😀 […] ${y}`],
    [`${x.slice(1)}😀 and so on ${y}`, `${x.slice(1)} […] ${y}`],
    [`${x}😀 and so on ${y}`, `${x} […] ${y}`],
    [`${x} and so on 😀${y.slice(2)}`, `${x} […] 😀${y.slice(2)}`],
    [`${x} and so on 😀${y.slice(1)}`, `${x} […] ${y.slice(1)}`],
    [`${x} and so on 😀${y}`, `${x} […] ${y}`],
    [`${x} […] 😀${y.slice(2)}`, `${x} […] 😀${y.slice(2)}`],
  ])("leaves out whole an emoji a cut falls in: %s", (text, kept) => {
    expect(opensAndEnds(text, 25)).toBe(kept);
  });

  it("asks who answers with no half of an emoji", () => {
    // Every other unit is the middle of an emoji, and one more letter moves them all.
    const long = ["", "x"].map((first) => `${first}${"😀".repeat(4000)}`);
    const { input, instructions } = choiceRequest(
      long.map((text, i) => ({
        handle: `iris-${i}`,
        id: `iris-${i}`,
        instructions: text,
        name: "Iris",
        role: "",
      })),
      [...long, ...long].map((text) => ({ role: "user", text }))
    );
    const sent = input.map(({ text }) => text);
    expect(sent.map((text) => Buffer.from(text).toString())).toStrictEqual(
      sent
    );
    // In JSON, half of one is written as an escape.
    expect(instructions).toContain("😀");
    expect(instructions).not.toContain(String.raw`\ud`);
  });
});
