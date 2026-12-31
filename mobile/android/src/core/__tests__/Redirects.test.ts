import { createServer } from "node:http";
import type { Server, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";

import { fetchHttp, Http } from "../Http";
import { serverJoinDoor } from "../JoinDoor";
import { Link } from "../Link";
import { NotSaved } from "../OpenFile";
import { Pairing } from "../Pairing";

const FLOW = "s".repeat(43);
const KEY = "p_abcdefghijklmnopqrstuvwxyz";
const INVITE = "AbCdEfGhIjKlMnOpQrStUv";
const MOVED = { status: "moved" };

const listen = async (server: Server): Promise<string> => {
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
};

describe("the way in, at an address that sends the app somewhere else", () => {
  let status: number;
  let reached: string[];
  let [link, other] = ["", ""];
  // It would let anyone in: whatever gets here was followed.
  const elsewhere = createServer((request, response) => {
    reached.push(`${request.method} ${request.url}`);
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ key: KEY, owner: "Eva", role: "member" }));
  });
  const moved = createServer((request, response) => {
    response.writeHead(status, { location: `${other}${request.url}` });
    response.end(JSON.stringify({ error: "invite", key: KEY, owner: "Eva" }));
  });
  const door = () =>
    serverJoinDoor(link, INVITE, { device: "Pixel 8", lang: () => "en" });

  beforeAll(async () => {
    other = await listen(elsewhere);
    link = await listen(moved);
    Http.setDefault(fetchHttp);
  });
  afterAll(() => {
    Http.setDefault(null);
    moved.close();
    elsewhere.close();
  });
  beforeEach(() => {
    [status, reached] = [302, []];
  });

  describe.each([301, 302, 303, 307, 308])("by a %i", (code) => {
    beforeEach(() => {
      status = code;
    });

    it.each<[string, () => Promise<unknown>]>([
      [
        "the invite",
        () =>
          door()
            .read()
            .then((read) => ({ status: read })),
      ],
      ["the email", () => door().ask("rui@example.com", FLOW)],
      ["the invite's own address", () => door().ask(null, null)],
      ["the email alone", () => door().askMember("rui@example.com", FLOW)],
      ["the code", () => door().use(FLOW, "123456")],
      ["the yes", () => door().join(FLOW, "Rui")],
    ])("doesn't take %s there, and says so", async (_, goes) => {
      await expect(goes()).resolves.toStrictEqual(MOVED);
      expect(reached).toStrictEqual([]);
    });

    it.each<[string, () => Promise<string>]>([
      ["name", () => door().joinOne("Rui")],
      ["one-time code", () => Pairing.redeem(link, INVITE, "Pixel 8")],
    ])("doesn't take the %s there, and says so", async (_, goes) => {
      await expect(goes()).rejects.toMatchObject({
        why: expect.stringContaining("leva a outro lugar") as string,
      });
      expect(reached).toStrictEqual([]);
    });
  });

  it("leaves every other request as it was", async () => {
    const answer = await fetchHttp.request({ url: `${link}/files` });
    expect([answer.status, reached]).toStrictEqual([200, ["GET /files"]]);
  });
});

describe("someone signed in, at a server that sends the app somewhere else", () => {
  let status: number;
  let lineMoves: boolean;
  let reached: string[];
  let [server, other] = ["", ""];
  let link: Link;
  const hello = (response: ServerResponse): void => {
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.write("event: hello\ndata: c1\n\n");
  };
  // It takes anything: whatever gets here was followed.
  const elsewhere = createServer((request, response) => {
    reached.push(`${request.method} ${request.url}`);
    if (request.url === "/events") hello(response);
    else response.end(JSON.stringify({ name: "Linear", path: "x" }));
  });
  const moved = createServer((request, response) => {
    if (request.url === "/events" && !lineMoves) hello(response);
    else
      response.writeHead(status, { location: `${other}${request.url}` }).end();
  });
  /** What the line says first. */
  const opens = (): Promise<string> =>
    new Promise((says) => {
      link.incoming(({ kind }) => says(kind));
    });

  beforeAll(async () => {
    other = await listen(elsewhere);
    server = await listen(moved);
  });
  beforeEach(() => {
    [lineMoves, reached] = [false, []];
    link = new Link(
      server,
      "secret-token",
      null,
      undefined,
      fetchHttp,
      1000
    );
  });
  afterEach(() => {
    link.stop();
  });
  afterAll(() => {
    for (const one of [moved, elsewhere]) {
      one.close();
      one.closeAllConnections();
    }
  });

  describe.each([301, 302, 303, 307, 308])("by a %i", (code) => {
    beforeEach(() => {
      status = code;
    });

    it("opens no line there", async () => {
      lineMoves = true;
      await expect(opens()).resolves.toBe("down");
      expect(reached).toStrictEqual([]);
    });

    it.each<[string, () => Promise<unknown>, unknown]>([
      ["a call", () => link.call("agents"), new Link.Failure.Offline()],
      [
        "a picture",
        () => link.fetch("artifact/a1/plan.png"),
        // The server's no: it isn't asked for again by itself.
        new Link.Failure.Refused(`HTTP ${code}`, String(code)),
      ],
      [
        "a file to save",
        () => link.bring({ name: "plan.csv", path: "artifact/a1/plan.csv" }),
        new NotSaved("failed"),
      ],
      [
        "a file sent",
        () => link.upload(Uint8Array.of(1), "a.txt", true),
        new Link.Failure.Refused("Não consegui enviar o arquivo."),
      ],
    ])("doesn't take %s there", async (_, asks, no) => {
      await expect(opens()).resolves.toBe("hello");
      await expect(asks()).rejects.toStrictEqual(no);
      expect(reached).toStrictEqual([]);
    });

    it("doesn't say there what the person has open", async () => {
      await expect(opens()).resolves.toBe("hello");
      await expect(link.viewing("a")).resolves.toBe(false);
      expect(reached).toStrictEqual([]);
    });

    it("doesn't finish a service's sign-in there", async () => {
      const back = { origin: server, code: "c", state: "s" };
      await expect(link.finishSignIn(back, "en")).resolves.toStrictEqual({
        kind: "inDoubt",
      });
      expect(reached).toStrictEqual([]);
    });
  });
});
