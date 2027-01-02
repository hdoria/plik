import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  NO_CONTACT,
  contactText,
  keptContact,
  publisherOf,
  serverContact,
  waysOut,
} from "../Contact";
import type { Contact, Ways } from "../Contact";
import { parseJSON } from "../Models";
import type { JSON as Value } from "../Models";

interface Cases {
  servers: { why: string; said: Value; takes: Partial<Contact> }[];
  ways: {
    why: string;
    answered?: boolean;
    said: Value;
    publisher: Value;
    ways: Partial<Ways>;
  }[];
}
// The same as in the iPhone's ContactTests.swift and, for what a server says, as the page reads it (test/mobile-contact.test.ts).
const cases = parseJSON(
  readFileSync(
    path.join(import.meta.dirname, "../../../../contact-cases.json"),
    "utf-8"
  )
) as unknown as Cases;

describe("what a server says of who answers there", () => {
  it.each(cases.servers)("takes $why", ({ said, takes }) => {
    const contact = serverContact(said);
    expect(contact).toStrictEqual({ ...NO_CONTACT, ...takes });
    expect(keptContact(contactText(contact))).toStrictEqual(contact);
  });

  it("takes an address as long as the page takes, and no longer", () => {
    const page = (letters: number): string =>
      `https://acme.example/${"a".repeat(letters - 21)}`;
    const email = (letters: number): string =>
      `help@${"a".repeat(letters - 13)}.example`;
    const read = (url: string, address: string): Contact =>
      serverContact({ support: { email: address, url } });
    expect(read(page(300), email(254))).toMatchObject({
      email: email(254),
      page: page(300),
    });
    expect(read(page(301), email(255))).toStrictEqual(NO_CONTACT);
  });

  it.each([null, "", "{", "[]", "7", "null", '"help@acme.example"'])(
    "is not known where what was kept is %j",
    (text) => {
      expect(keptContact(text)).toBeNull();
    }
  );
});

describe("where the app sends people", () => {
  it.each(cases.ways)("is $why", ({ answered, said, publisher, ways }) => {
    const contact = answered === false ? null : serverContact(said);
    expect(
      waysOut(
        { contact, origin: "https://acme.example" },
        publisherOf(publisher)
      )
    ).toStrictEqual({
      answerHours: null,
      email: null,
      page: null,
      privacy: null,
      ...ways,
    });
  });

  it.each([
    ["https://acme.example", "https://acme.example/brand/legal/privacy"],
    ["https://acme.example/", "https://acme.example/brand/legal/privacy"],
    ["https://192.0.2.7:7443", "https://192.0.2.7:7443/brand/legal/privacy"],
  ])("has the policy at the address the phone knows, %s", (origin, privacy) => {
    const contact = { ...NO_CONTACT, privacy: "/brand/legal/privacy" };
    expect(waysOut({ contact, origin }, publisherOf(null)).privacy).toBe(
      privacy
    );
  });

  it("promises a whole number of hours, up to 30 days", () => {
    const promised = (answerHours: Value): number | null =>
      publisherOf({ answerHours, supportEmail: "app@app.example" }).answerHours;
    expect([1, 48, 720].map(promised)).toStrictEqual([1, 48, 720]);
    for (const none of [0, -1, 721, 1.5, true, "48", null]) {
      expect(promised(none)).toBeNull();
    }
  });
});
