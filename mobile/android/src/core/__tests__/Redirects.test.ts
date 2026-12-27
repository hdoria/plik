import { createServer } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { fetchHttp, Http } from "../Http";
import { serverJoinDoor } from "../JoinDoor";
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
