import { expect, it } from "vitest";

import { L } from "../L";
import { Message } from "../Models";

it("a message taken back says so in the language spoken when it is read", () => {
  const before = L.translate;
  try {
    const message = Message.decode({ deletedAt: 1, id: "m", text: "" });
    expect(message.text).toBe("Mensagem apagada");
    L.translate = () => "Message deleted";
    expect([message.text, message.copy({ at: 2 }).text]).toStrictEqual([
      "Message deleted",
      "Message deleted",
    ]);
    expect(Message.decode({ id: "m", text: "hi" }).copy().text).toBe("hi");
  } finally {
    L.translate = before;
  }
});

it("only an agent's delivered answer carries a result and opens a web page", () => {
  const agent = { author: { id: "lia", kind: "agent" }, id: "m" };
  const result = {
    link: "https://example.org/p",
    needs: "Review",
    passed: true,
    run: 2,
    status: "checked",
  };
  expect(Message.decode({ ...agent, result }).result).toMatchObject(result);
  expect(Message.decode({ ...agent, deletedAt: 1, result }).result).toBeNull();
  expect(Message.decode({ id: "m", result }).result).toBeNull();
  expect(Message.decode({ ...agent, result: { ...result, passed: false } }).result).toBeNull();
  for (const link of ["file:///bad", "https://name:pass@site", "custom://open"]) {
    expect(Message.decode({ ...agent, result: { ...result, link } }).result?.link).toBeUndefined();
  }
});
