// One person's invite where the server sends email (docs/adr/0013), as the
// Android app does it: the owner makes it with the app's own Store, and the
// person comes in by its link with the desk of an invite, against the built
// server and a real PostgreSQL. The iPhone's desk asks for the same. An SMTP
// server on 127.0.0.1 takes the codes. Needs `npm run build` and Docker: runs
// only with POSTGRES_PROOF=1.
import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { PostgresPeople } from "../src/core/postgres/people";
import { builtServer, builtServerReady } from "./helpers/built-server";
import type { BuiltServer } from "./helpers/built-server";
import { fakeSmtp } from "./helpers/fake-smtp";
import type { FakeSmtp } from "./helpers/fake-smtp";
import { withoutFirstSetup } from "./helpers/first-setup";
import { phoneApp } from "./helpers/phone-app";
import type {
  PhoneApp,
  PhoneJoinDesk,
  PhoneJoinDoor,
  PhoneStore,
} from "./helpers/phone-app";

const SOON = { interval: 50, timeout: 20_000 };
const LATE = 120_000;

interface Made {
  code: string;
  email: string;
  id: string;
}

const isMade = (value: unknown): value is Omit<Made, "email"> =>
  typeof value === "object" &&
  value !== null &&
  "code" in value &&
  typeof value.code === "string" &&
  "id" in value &&
  typeof value.id === "string";

describe.skipIf(!builtServerReady)("an invite for one, on a phone", () => {
  let app: PhoneApp;
  let server: BuiltServer;
  let smtp: FakeSmtp;
  let ana: PhoneStore;
  let count = 0;
  // What must never be in the log: the invites' codes, and who they were for.
  const secrets: string[] = [];
  const phones: PhoneStore[] = [];

  const settings = () => ({
    TUCANO_SMTP_FROM: "popos@example.com",
    TUCANO_SMTP_HOST: "127.0.0.1",
    TUCANO_SMTP_PORT: String(smtp.port),
    TUCANO_SMTP_SECURITY: "none",
    TUCANO_URL: "https://popos.example.com/",
  });

  const phone = async (key: string): Promise<PhoneStore> => {
    const store = new app.Store(
      { id: randomUUID(), origin: server.url, pin: null },
      key
    );
    phones.push(store);
    store.start();
    await vi.waitFor(() => {
      expect(store.phase).toBe("live");
    }, SOON);
    return store;
  };

  const invited = async (name: string): Promise<Made> => {
    count += 1;
    const email = `pessoa.${count}@example.com`;
    const made = await ana.request("invitePerson", {
      email,
      name,
      role: "member",
    });
    if (!isMade(made)) {
      throw new Error("the server gave no invite");
    }
    secrets.push(made.code, email);
    return { code: made.code, email, id: made.id };
  };

  const opened = async (
    { code }: Made,
    through: (door: PhoneJoinDoor) => PhoneJoinDoor = (door) => door
  ): Promise<PhoneJoinDesk> => {
    const who = { device: "Pixel", lang: () => "pt" };
    const desk = new app.JoinDesk(
      through(app.serverJoinDoor(server.url, code, who))
    );
    await desk.open();
    return desk;
  };

  const codesTo = (email: string): string[] =>
    smtp.mails.flatMap(({ code, to }) =>
      to === email && code !== undefined ? [code] : []
    );
  /** The code that `asking` for one sends to this address. */
  const codeBy = async (
    desk: PhoneJoinDesk,
    email: string,
    asking: () => Promise<void>
  ): Promise<string> => {
    const had = codesTo(email).length;
    await asking();
    expect([desk.step, desk.problem]).toStrictEqual(["code", null]);
    await vi.waitFor(() => {
      expect(codesTo(email).length).toBeGreaterThan(had);
    }, SOON);
    return codesTo(email).at(-1) ?? "";
  };
  const confirmed = async (
    desk: PhoneJoinDesk,
    { email }: Made
  ): Promise<string> =>
    await codeBy(desk, email, async () => {
      await desk.confirm();
    });

  const members = async (): Promise<{ email: string; name: string }[]> => {
    const { rows } = await server.admin.query<{ email: string; name: string }>(
      `SELECT p.name, e.email FROM people p JOIN person_emails e ON e.person_id = p.id
        WHERE p.active AND p.role = 'member' ORDER BY p.created_at, p.name`
    );
    return rows;
  };

  beforeAll(async () => {
    app = await phoneApp();
    smtp = await fakeSmtp();
    server = await builtServer("Pomar");
    server.command("owner", "Ana Prado");
    await withoutFirstSetup(server.admin);
    await server.start(settings());
    const { rows } = await server.admin.query<{ id: string }>(
      "SELECT id FROM people WHERE role = 'owner'"
    );
    const key = await new PostgresPeople(server.admin).deviceKey(
      rows[0]?.id ?? "",
      "phone"
    );
    ana = await phone(key?.key ?? "");
  }, 300_000);

  afterAll(async () => {
    for (const store of phones) {
      store.stop();
    }
    await server?.clean();
    await smtp?.close();
  }, LATE);

  it(
    "takes the code sent to its address, then the name, and they are in with that email",
    async () => {
      const made = await invited("Bia Lima");
      const desk = await opened(made);
      expect(desk).toMatchObject({
        codeTo: "p•••@example.com",
        invited: { by: "Ana Prado" },
        step: "confirm",
        suggested: "Bia Lima",
      });
      const code = await confirmed(desk, made);
      expect(desk.email).toBe("p•••@example.com");
      const wrong = code === "000000" ? "111111" : "000000";
      await expect(desk.enter(wrong)).resolves.toBeNull();
      expect(desk.problem).toMatchObject({ kind: "wrong" });
      await expect(desk.enter(code)).resolves.toBeNull();
      expect([desk.step, desk.problem]).toStrictEqual(["name", null]);
      const came = await desk.join("Bia Lima");
      expect(came?.joined).toBeTruthy();
      await expect(members()).resolves.toStrictEqual([
        { email: made.email, name: "Bia Lima" },
      ]);
      const bia = await phone(came?.key ?? "");
      expect(bia.me?.name).toBe("Bia Lima");
    },
    LATE
  );

  it(
    "cancelled before the name, it lets no one in",
    async () => {
      const made = await invited("Caio Reis");
      const desk = await opened(made);
      await desk.enter(await confirmed(desk, made));
      expect(desk.step).toBe("name");
      await ana.request("revokeInvite", { id: made.id });
      await expect(desk.join("Caio Reis")).resolves.toBeNull();
      expect(desk.problem).toMatchObject({ kind: "said" });
      desk.change();
      await desk.confirm();
      expect([desk.step, desk.codeTo]).toStrictEqual([
        "stopped",
        "p•••@example.com",
      ]);
      await expect(members()).resolves.toHaveLength(1);
    },
    LATE
  );

  it(
    "cancelled before it is opened, it says so instead of asking for anything",
    async () => {
      const made = await invited("Nara Dias");
      await ana.request("revokeInvite", { id: made.id });
      const desk = await opened(made);
      expect(desk).toMatchObject({
        codeTo: null,
        problem: null,
        several: false,
        step: "stopped",
      });
      await expect(members()).resolves.toHaveLength(1);
    },
    LATE
  );

  it(
    "after a lost answer of someone who did join, their email opens the account",
    async () => {
      const made = await invited("Elis Nunes");
      const desk = await opened(made, (door) => ({
        ...door,
        join: async (...yes) => {
          await door.join(...yes);
          return { status: "unreachable" };
        },
      }));
      await desk.enter(await confirmed(desk, made));
      await expect(desk.join("Elis Nunes")).resolves.toBeNull();
      expect([desk.step, desk.problem]).toStrictEqual([
        "name",
        { kind: "no-answer" },
      ]);
      await expect(members()).resolves.toHaveLength(2);

      desk.change();
      await desk.confirm();
      expect([desk.step, desk.problem]).toStrictEqual([
        "email",
        { kind: "maybe-in" },
      ]);
      const again = await codeBy(desk, made.email, async () => {
        await desk.sendCode(made.email);
      });
      const came = await desk.enter(again);
      expect(came?.joined).toBeFalsy();
      const elis = await phone(came?.key ?? "");
      expect(elis.me?.name).toBe("Elis Nunes");
      await expect(members()).resolves.toHaveLength(2);
    },
    LATE
  );

  it("left no invite, address or code in what the server printed", () => {
    const printed = server.log();
    expect(secrets.length).toBeGreaterThan(0);
    for (const secret of secrets) {
      expect(printed).not.toContain(secret);
    }
    const codes = smtp.mails.flatMap(({ code }) => code ?? []);
    expect(codes.length).toBeGreaterThan(0);
    for (const code of codes) {
      expect(printed).not.toMatch(new RegExp(`\\b${code}\\b`, "u"));
    }
  });

  it(
    "says that no code can go on a server that stopped sending email, and goes on once it does",
    async () => {
      const made = await invited("Duda Reis");
      await server.stop();
      await server.start({ TUCANO_URL: "https://popos.example.com/" });
      const desk = await opened(made);
      expect(desk).toMatchObject({
        codeTo: "p•••@example.com",
        step: "confirm",
      });
      await desk.confirm();
      expect([desk.step, desk.problem]).toStrictEqual([
        "confirm",
        { kind: "no-email" },
      ]);
      await server.stop();
      await server.start(settings());
      const code = await confirmed(desk, made);
      await expect(desk.enter(code)).resolves.toBeNull();
      const came = await desk.join("Duda Reis");
      expect(came?.joined).toBeTruthy();
      // Opened again once it was used, it says so before any name.
      const again = await opened(made);
      expect([again.step, again.several]).toStrictEqual(["stopped", false]);
    },
    LATE
  );
});
