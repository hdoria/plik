// When a channel's #name is written beside its label (channel-handle.ts).
import { describe, expect, it } from "vitest";

import { channelHandle } from "../src/renderer/src/channel-handle";
import { channelName } from "../src/shared/types";

describe("a channel's #name beside its label", () => {
  it.each([
    ["the same word", "vendas"],
    ["accents", "formação"],
    ["capitals", "VENDAS"],
    ["spaces", "comissão  de vendas"],
    ["spaces around", "  Vendas "],
    ["a dotted capital, in Turkish", "İletişim"],
    ["accents written apart", "Formac\u0327a\u0303o"],
  ])("goes with %s", (_, label) => {
    expect(channelHandle(channelName(label), label)).toBeUndefined();
  });

  it.each([
    ["another word", "comercial", "Vendas"],
    ["a number, for a second channel with the label", "vendas-2", "Vendas"],
    ["a sign the #name can't hold", "rd", "R&D"],
    ["a letter the #name can't hold", "sats", "Satış"],
    ["no letter it can hold", "canal", "营销"],
  ])("stays with %s", (_, name, label) => {
    expect(channelHandle(name, label)).toBe(`#${name}`);
  });

  it("is not there without a label, when the #name is the name", () => {
    expect(channelHandle("vendas", undefined)).toBeUndefined();
    expect(channelHandle("vendas", "")).toBeUndefined();
  });
});
