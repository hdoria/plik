import { beforeEach, describe, expect, test, vi } from "vitest";

import { NO_CONTACT } from "../../core/Contact";
import type { Contact } from "../../core/Contact";
import { brand } from "../Brand";
import { Help, useWays } from "../Help";

vi.mock("react", async (original) => ({
  ...(await original<object>()),
  ...(await import("../../screens/__tests__/onScreen")).hooks,
}));
vi.mock(
  "@react-native-async-storage/async-storage",
  async () => await import("./phone")
);
vi.mock("expo-localization", async () => await import("./phone"));
/** Who publishes the app, which the repository leaves empty. */
const product = vi.hoisted(() => ({
  displayName: "Product",
  publisher: {
    answerHours: 48,
    privacyUrl: "https://app.example/privacy",
    supportEmail: "app@app.example",
    supportUrl: "",
  },
}));
vi.mock("../../generated/product.json", () => ({ default: product }));

const ACME = { id: "one", name: "acme.example", origin: "https://acme.example" };
const OTHER = { id: "two", name: "other.example", origin: "https://other.example" };
const HELP: Contact = {
  email: "help@acme.example",
  page: "https://help.acme.example/",
  privacy: "/brand/legal/privacy",
};
const open = async (
  { id }: typeof ACME,
  contact: Contact = NO_CONTACT
): Promise<void> => {
  await brand.renew(
    id,
    async () => await Promise.resolve({ contact, name: "Acme Works" })
  );
};
const message = { id: "m1", text: "Oi" };
/** Who a mailto: goes to, as an e-mail app reads it, and what it is about. */
const read = (
  link: string | null
): { to: string[]; subject: string | null; body: string | null } => {
  const { pathname, searchParams } = new URL(link ?? "");
  return {
    body: searchParams.get("body"),
    subject: searchParams.get("subject"),
    to: pathname.split(",").map(decodeURIComponent),
  };
};

beforeEach(() => {
  brand.erase(ACME.id);
  brand.erase(OTHER.id);
});

describe("help, the policy and a problem", () => {
  test("go to the company of the server", async () => {
    await open(ACME, HELP);
    const ways = useWays(ACME);
    expect(Help.support(ways)).toBe(HELP.page);
    expect(ways.privacy).toBe("https://acme.example/brand/legal/privacy");
    expect(read(Help.problem(ways))).toStrictEqual({
      body: "",
      subject: "Acme Works no Android",
      to: ["help@acme.example"],
    });
    expect(ways.answerHours).toBeNull();
  });

  test("go to the one way there is", async () => {
    await open(ACME, { ...NO_CONTACT, page: HELP.page });
    expect(Help.problem(useWays(ACME))).toBe(HELP.page);
    await open(ACME, { ...NO_CONTACT, email: HELP.email });
    expect(read(Help.support(useWays(ACME))).to).toStrictEqual([
      "help@acme.example",
    ]);
  });

  test("go to who publishes the app where the server says nothing", async () => {
    await open(ACME);
    const ways = useWays(ACME);
    expect(read(Help.support(ways)).to).toStrictEqual(["app@app.example"]);
    expect(ways).toMatchObject({
      answerHours: 48,
      privacy: "https://app.example/privacy",
    });
  });

  test("go nowhere with nobody to answer", () => {
    const nobody = {
      answerHours: null,
      email: null,
      page: null,
      privacy: null,
    };
    expect([Help.support(nobody), Help.problem(nobody)]).toStrictEqual([
      null,
      null,
    ]);
  });
});

describe("a report of a message", () => {
  test("goes to the company of its server, with what it said, who and where", async () => {
    await open(ACME, HELP);
    const report = Help.report(message, "Lia", ACME);
    const { to, subject, body } = read(report.mail);
    expect(to).toStrictEqual(["help@acme.example"]);
    expect(subject).toBe("Denúncia: uma mensagem em Acme Works");
    expect(body).toMatch(
      /\nDe: Lia\nServidor: acme\.example\nMensagem: m1\n\nOi$/u
    );
    expect(report.text).toBe(`${subject}\n\n${body}`);
  });

  test("has only the page of a company that gives no e-mail", async () => {
    await open(ACME, { ...NO_CONTACT, page: HELP.page });
    expect(Help.report(message, "Lia", ACME)).toMatchObject({
      email: null,
      mail: null,
      page: HELP.page,
    });
  });

  test("goes to who publishes the app where the company gives no way", async () => {
    await open(ACME);
    expect(Help.report(message, "Lia", ACME).email).toBe("app@app.example");
  });

  test("goes to nobody before the server has answered once, as it may have its own", async () => {
    const nobody = { email: null, mail: null, page: null };
    await brand.renew(ACME.id, async () => await Promise.resolve(null));
    expect(Help.report(message, "Lia", ACME)).toMatchObject(nobody);
    expect(useWays(ACME)).toStrictEqual({
      answerHours: null,
      email: null,
      page: null,
      privacy: "https://app.example/privacy",
    });
    await open(ACME, HELP);
    expect(Help.report(message, "Lia", ACME).email).toBe(HELP.email);
    // Nor to the company of another server.
    expect(Help.report(message, "Lia", OTHER)).toMatchObject(nobody);
  });

  test("goes to one person, whatever is before the @", async () => {
    await open(ACME, {
      ...NO_CONTACT,
      email: "eve%40evil.example%2Chelp+plik@acme.example",
    });
    expect(read(Help.report(message, "Lia", ACME).mail).to).toStrictEqual([
      "eve%40evil.example%2Chelp+plik@acme.example",
    ]);
  });

  test("is cut in the e-mail when it is long, never in the middle of an emoji, and is whole to copy", async () => {
    await open(ACME, HELP);
    for (const before of ["", "a"]) {
      const text = `${before}${"🦜".repeat(5000)}`;
      const report = Help.report({ id: "m1", text }, "Lia", ACME);
      const { body } = read(report.mail);
      expect([...(body ?? "")]).toHaveLength(4000);
      expect(body).toMatch(/🦜$/u);
      expect(report.text.endsWith(text)).toBe(true);
    }
  });

  test("goes even with half an emoji in it", async () => {
    await open(ACME, HELP);
    const report = Help.report({ id: "m1", text: "Oi \uD83E" }, "Lia", ACME);
    expect(read(report.mail).body).toMatch(/\n\nOi \uFFFD$/u);
  });
});
