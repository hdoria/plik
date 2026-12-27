// One person's invite where the server sends email (docs/adr/0013), as the
// Android app does it: the owner makes it with the app's own Store, and the
// person comes in by its link with the desk of an invite, against the built
// server and a real PostgreSQL. The iPhone's desk asks for the same: on a Mac, a
// test of its own (LiveTests.swift) opens invites whose code can't go. An SMTP
// server on 127.0.0.1 takes the codes. Needs `npm run build` and Docker: runs
// only with POSTGRES_PROOF=1.
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { PostgresPeople } from "../src/core/postgres/people";
import { builtServer, builtServerReady } from "./helpers/built-server";
import type { BuiltServer } from "./helpers/built-server";
import { fakeSmtp } from "./helpers/fake-smtp";
import type { FakeSmtp } from "./helpers/fake-smtp";
import { withoutFirstSetup } from "./helpers/first-setup";
import { iphone, isMac } from "./helpers/iphone-core";
import { phoneApp } from "./helpers/phone-app";
import type {
  PhoneApp,
  PhoneInvite,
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
  let anasKey = "";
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

  /** The link for several people: there is one at a time. */
  let several: Made | undefined;
  const forSeveral = async (): Promise<Made> => {
    if (several === undefined) {
      const made = await ana.request("createSharedInvite", {});
      if (!isMade(made)) {
        throw new Error("the server gave no link");
      }
      secrets.push(made.code);
      several = { ...made, email: "" };
    }
    return several;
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

  /** What happens while the server sends no email. */
  const withoutEmail = async (what: () => Promise<void>): Promise<void> => {
    await server.stop();
    await server.start({ TUCANO_URL: "https://popos.example.com/" });
    try {
      await what();
    } finally {
      await server.stop();
      await server.start(settings());
      // Her line fell twice in a moment, and each fall like that makes the app wait longer: she opens it again.
      ana.stop();
      ana = await phone(anasKey);
    }
  };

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
    anasKey = key?.key ?? "";
    ana = await phone(anasKey);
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

  it(
    "says on opening that no code can go once the server stops sending email, and asks for it once it sends again",
    async () => {
      const made = await invited("Duda Reis");
      const many = await forSeveral();
      await withoutEmail(async () => {
        for (const [one, isLink] of [
          [made, false],
          [many, true],
        ] as const) {
          // oxlint-disable-next-line eslint/no-await-in-loop -- one after another
          const desk = await opened(one);
          expect(desk).toMatchObject({
            codeTo: null,
            invited: null,
            problem: null,
            several: isLink,
            step: "no-code",
          });
        }
      });
      const desk = await opened(made);
      const code = await confirmed(desk, made);
      await expect(desk.enter(code)).resolves.toBeNull();
      const came = await desk.join("Duda Reis");
      expect(came?.joined).toBeTruthy();
      // Opened again once it was used, it says so before any name.
      const again = await opened(made);
      expect([again.step, again.several]).toStrictEqual(["stopped", false]);
      const link = await opened(many);
      expect(link.step).toBe("email");
    },
    LATE
  );

  it(
    "says the same when the server stops midway, at the code's request, at the code and at the name",
    async () => {
      const [asking, typing, naming] = [
        await invited("Ivo Sá"),
        await invited("Lia Sá"),
        await invited("Noa Sá"),
      ];
      const atRequest = await opened(asking);
      const atCode = await opened(typing);
      const code = await confirmed(atCode, typing);
      const atName = await opened(naming);
      await atName.enter(await confirmed(atName, naming));
      expect([atRequest.step, atCode.step, atName.step]).toStrictEqual([
        "confirm",
        "code",
        "name",
      ]);
      const before = await members();
      await withoutEmail(async () => {
        await atRequest.confirm();
        await expect(atCode.enter(code)).resolves.toBeNull();
        await expect(atName.join("Noa Sá")).resolves.toBeNull();
      });
      for (const desk of [atRequest, atCode, atName]) {
        expect([desk.step, desk.problem]).toStrictEqual(["no-code", null]);
      }
      await expect(members()).resolves.toStrictEqual(before);
      // It spent nothing: the link opened again goes on.
      const again = await opened(naming);
      await again.enter(await confirmed(again, naming));
      const came = await again.join("Noa Sá");
      expect(came?.joined).toBeTruthy();
    },
    LATE
  );

  it(
    "is marked in the list while its code can't go, and another link takes its place",
    async () => {
      const made = await invited("Tom Vaz");
      const desk = new app.InviteDesk(ana, server.url);
      const listed = async (id: string): Promise<PhoneInvite | undefined> => {
        await vi.waitFor(async () => {
          await desk.read();
          expect(desk.lost).toBeFalsy();
        }, SOON);
        return desk.list?.find((one) => one.id === id);
      };
      const before = await listed(made.id);
      expect([before?.needsAnother, before?.marks]).toStrictEqual([false, []]);
      await withoutEmail(async () => {
        const waiting = await listed(made.id);
        expect(waiting?.marks).toStrictEqual(["needs-another"]);
        expect([waiting?.note(true), waiting?.note(false)]).toStrictEqual([
          "make-another",
          "needs-another",
        ]);
        if (waiting) {
          await desk.renew(waiting);
        }
        const code =
          new URL(desk.link?.link ?? "").searchParams.get("invite") ?? "";
        expect(code !== "" && code !== made.code).toBeTruthy();
        secrets.push(code);
        await expect(listed(made.id)).resolves.toBeUndefined();
        const another = desk.list?.find(({ name }) => name === "Tom Vaz");
        expect(another?.marks).toStrictEqual([]);
        // The new one asks for no code, so it goes on without email.
        const theirs = await opened({ ...made, code });
        expect(theirs.step).toBe("one");
        const came = await theirs.joinOne("Tom Vaz");
        expect(came?.joined).toBeTruthy();
      });
    },
    LATE
  );

  // The two take turns by files: the phone says how far it is, and the server
  // stops sending email in between.
  it.skipIf(!isMac)(
    "says the same in the iPhone app's core: on opening, midway and in the list",
    async () => {
      const [asking, typing, naming] = [
        await invited("Ada Luz"),
        await invited("Bento Luz"),
        await invited("Cora Luz"),
      ];
      const shared = await forSeveral();
      const turns = mkdtempSync(path.join(tmpdir(), "iphone-no-code-"));
      const tell = (name: string, text: string): void => {
        writeFileSync(path.join(turns, name), text, { flush: true });
      };
      const reached = async (name: string): Promise<void> => {
        await vi.waitFor(
          () => {
            expect(existsSync(path.join(turns, name))).toBeTruthy();
          },
          { interval: 50, timeout: 240_000 }
        );
      };
      const before = await members();
      try {
        tell(
          "links",
          JSON.stringify({
            asking: `${server.url}/?invite=${asking.code}`,
            id: asking.id,
            naming: `${server.url}/?invite=${naming.code}`,
            owner: `${server.url}/?token=${anasKey}`,
            shared: `${server.url}/?invite=${shared.code}`,
            typing: `${server.url}/?invite=${typing.code}`,
          })
        );
        const running = iphone("LiveNoCodeTests", {
          TUCANO_TEST_NO_CODE: turns,
        });
        const turn = async (): Promise<void> => {
          await reached("asked");
          await vi.waitFor(() => {
            expect(codesTo(typing.email)).toHaveLength(1);
            expect(codesTo(naming.email)).toHaveLength(1);
          }, SOON);
          tell(
            "codes",
            JSON.stringify({
              naming: codesTo(naming.email)[0],
              typing: codesTo(typing.email)[0],
            })
          );
          await reached("midway");
          await withoutEmail(async () => {
            tell("quiet", "");
            await running;
          });
        };
        // A test that ended before its turn says why below.
        await Promise.race([turn(), running]);
        let said = await running;
        for (const secret of [...secrets, anasKey]) {
          said = said.replaceAll(secret, "[secret]");
        }
        // A filter that finds no test, or one that is skipped, ends well too.
        expect(said).toContain(
          'Test "an invite whose code can\'t go says so on opening, midway and in the list" passed'
        );
      } finally {
        rmSync(turns, { force: true, recursive: true });
      }
      await expect(members()).resolves.toStrictEqual(before);
    },
    330_000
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
});
