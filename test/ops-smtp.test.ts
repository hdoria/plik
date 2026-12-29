// How the commands of a host send an email (ops/smtp.ts), against servers on
// this machine: over TLS or not at all, and with what the server said kept out
// of the reason.
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer } from "node:net";
import type { AddressInfo, Server, Socket } from "node:net";
import path from "node:path";
import { createServer as createTlsServer } from "node:tls";

import { expect, onTestFinished, test } from "vitest";

import { NotSentError, sendEmail } from "../ops/smtp";
import type { Email, Sending } from "../ops/smtp";
import type { MailConfig } from "../src/server/mail-config";
import { fakeSmtp } from "./helpers/fake-smtp";
import type { FakeSmtp } from "./helpers/fake-smtp";

const fixture = (name: string): string =>
  readFileSync(path.join(import.meta.dirname, "fixtures", name), "utf-8");
const PAIR = { cert: fixture("test-root.crt"), key: fixture("test-root.key") };
const PASSWORD = "not a real one";
const EMAIL = {
  subject: "PopOS: problem: acme (server)",
  text: `Olá\n.\n..two\n${"long ".repeat(400)}\nend\n`,
  to: "ops@example.com",
};

const send = async (
  port: number,
  security: MailConfig["security"],
  more: Partial<Sending> & {
    email?: Partial<Email>;
    host?: string;
    user?: string;
  } = {}
): Promise<void> => {
  const { email, host = "127.0.0.1", user = "popos", ...sending } = more;
  await sendEmail(
    {
      from: "popos@example.com",
      host,
      port,
      security,
      ...(user === "" ? {} : { password: PASSWORD, user }),
    },
    { ...EMAIL, ...email },
    { signal: new AbortController().signal, ...sending }
  );
};
const why = async (sent: Promise<void>): Promise<NotSentError> => {
  try {
    await sent;
  } catch (error) {
    if (error instanceof NotSentError) {
      return error;
    }
    throw error;
  }
  throw new Error("It was sent");
};

const fake = async (o: Parameters<typeof fakeSmtp>[0]): Promise<FakeSmtp> => {
  const smtp = await fakeSmtp(o);
  onTestFinished(smtp.close);
  return smtp;
};

// One that gives these answers in this order, whatever it hears, each after
// what `hold` says of it, in milliseconds.
const scripted = async (
  answers: string[],
  tls = false,
  hold: (said: string) => number = () => 0
): Promise<{ heard: string[]; port: number }> => {
  const heard: string[] = [];
  const open: Socket[] = [];
  const talk = (socket: Socket): void => {
    const left = [...answers];
    let buffer = "";
    let end = "\r\n";
    const answer = (): void => {
      const said = left.shift();
      if (said !== undefined) {
        end = said.startsWith("354") ? "\r\n.\r\n" : "\r\n";
        setTimeout(() => {
          socket.write(`${said}\r\n`);
        }, hold(said));
      }
    };
    open.push(socket);
    socket.on("error", () => {
      socket.destroy();
    });
    socket.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("latin1");
      if (buffer.endsWith(end)) {
        heard.push(buffer.slice(0, -end.length));
        buffer = "";
        answer();
      }
    });
    answer();
  };
  const server: Server = tls ? createTlsServer(PAIR, talk) : createServer(talk);
  onTestFinished(() => {
    for (const socket of open) {
      socket.destroy();
    }
    server.close();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  // eslint-disable-next-line typescript/no-unsafe-type-assertion
  return { heard, port: (server.address() as AddressInfo).port };
};

test("hands the email over whole, once TLS is up and its certificate checks out", async () => {
  const smtp = await fake({ starttls: true, tls: PAIR });
  await send(smtp.port, "starttls", { ca: PAIR.cert });
  expect(smtp.mails).toStrictEqual([
    { ...EMAIL, from: "popos@example.com", text: EMAIL.text },
  ]);
  const [, ...after] = smtp.heard.join("\n").split("STARTTLS");
  expect(after.join("")).toContain("AUTH PLAIN");
  expect(smtp.heard.slice(0, 2)).toStrictEqual([
    "EHLO [127.0.0.1]",
    "STARTTLS",
  ]);
});

test("speaks TLS from the first byte when it is asked to", async () => {
  const talk = ["220 hi", "250 AUTH PLAIN", "235 in", "250 a", "250 b"];
  const good = await scripted([...talk, "354 go", "250 taken"], true);
  await send(good.port, "tls", { ca: PAIR.cert });
  expect(good.heard.at(3)).toBe("RCPT TO:<ops@example.com>");
  const strange = await scripted(talk, true);
  const error = await why(send(strange.port, "tls"));
  expect(error.message).toMatch(/connecting: DEPTH_ZERO_SELF_SIGNED_CERT$/u);
  expect(strange.heard).toStrictEqual([]);
});

test.each([
  ["offers no TLS", {}, "securing the connection: it answered 502"],
  [
    "has a certificate nobody vouches for",
    { starttls: true, tls: PAIR },
    "securing the connection: DEPTH_ZERO_SELF_SIGNED_CERT",
  ],
])(
  "says neither the password nor the email to a server that %s",
  async (_what, options, message) => {
    const smtp = await fake(options);
    const error = await why(send(smtp.port, "starttls"));
    expect(error.message).toBe(`127.0.0.1:${smtp.port}, ${message}`);
    expect(error.perhaps).toBeFalsy();
    expect(smtp.heard).toStrictEqual(["EHLO [127.0.0.1]", "STARTTLS"]);
  }
);

// The commands are for Linux and macOS, where this address reaches 127.0.0.1.
// The certificate, from an authority that is known here, doesn't have it.
test.skipIf(process.platform === "win32")(
  "a certificate made for another host is refused",
  async () => {
    const smtp = await fake({ starttls: true, tls: PAIR });
    const other = { ca: PAIR.cert, host: "::ffff:127.0.0.1" };
    const error = await why(send(smtp.port, "starttls", other));
    expect(error.message).toMatch(
      /securing the connection: ERR_TLS_CERT_ALTNAME_INVALID$/u
    );
    expect(smtp.heard).toStrictEqual(["EHLO [127.0.0.1]", "STARTTLS"]);
  }
);

test("what was said before TLS counts for nothing", async () => {
  const smtp = await scripted(["220 hi", "250 STARTTLS", "220 go\r\n250 AUTH"]);
  const error = await why(send(smtp.port, "starttls", { ca: PAIR.cert }));
  expect(error.message).toContain("it said more than it was asked");
  expect(smtp.heard).toHaveLength(2);
});

test("signs in the way the server takes, or not at all", async () => {
  const rest = ["250 a", "250 b", "354 go", "250 taken"];
  const login = await scripted([
    "220-hi\r\n220 there",
    "250-fake\r\n250-AUTH=LOGIN XOAUTH2\r\n250 SIZE",
    "334 VXNlcm5hbWU6",
    "334 UGFzc3dvcmQ6",
    "235 in",
    ...rest,
  ]);
  await send(login.port, "none");
  expect(
    login.heard.slice(1, 4).map((line, i) => (i ? atob(line) : line))
  ).toStrictEqual(["AUTH LOGIN", "popos", PASSWORD]);
  const other = await scripted([
    "220 hi",
    "250 AUTH XOAUTH2 PLAIN-CLIENTTOKEN",
  ]);
  const error = await why(send(other.port, "none"));
  expect(error.message).toContain(
    "signing in: it takes neither PLAIN nor LOGIN"
  );
  const open = await scripted(["220 hi", "250 fake", ...rest]);
  await send(open.port, "none", { user: "" });
  expect(open.heard[1]).toBe("MAIL FROM:<popos@example.com>");
});

test("a reason has the step and the code, and never the server's words", async () => {
  const smtp = await fake({});
  smtp.refuse("535 5.7.8 popos can't come in with not a real one");
  const refused = await why(send(smtp.port, "none"));
  expect(refused.message).toBe(
    `127.0.0.1:${smtp.port}, signing in: it answered 535 5.7.8`
  );
  smtp.refuse("550 no such box ops@example.com");
  const unknown = await why(send(smtp.port, "none"));
  expect(unknown.message).toMatch(/giving the address: it answered 550$/u);
  await smtp.close();
  const gone = await why(send(smtp.port, "none"));
  expect(gone.message).toMatch(/connecting: ECONNREFUSED$/u);
  expect(gone.perhaps).toBeFalsy();
});

test("tells an answer that was lost from one that refused", async () => {
  const smtp = await fake({});
  smtp.hangUp(true);
  const lost = await why(send(smtp.port, "none"));
  expect(lost.message).toMatch(/giving the email: it hung up$/u);
  expect(lost.perhaps).toBeTruthy();
  const talk = ["220 hi", "250 AUTH PLAIN", "235 in", "250 a", "250 b"];
  const full = await scripted([...talk, "354 go", "552 too much"]);
  const refused = await why(send(full.port, "none"));
  expect(refused.message).toMatch(/giving the email: it answered 552$/u);
  expect(refused.perhaps).toBeFalsy();
});

test("a server that never answers holds nobody", async () => {
  const silent = await scripted([]);
  const late = await why(send(silent.port, "none", { stepMs: 100 }));
  expect(late.message).toMatch(/connecting: it took too long$/u);
  // One that agrees to TLS and then says nothing.
  const half = await scripted(["220 hi", "250 STARTTLS", "220 go"]);
  const began = performance.now();
  const stuck = await why(send(half.port, "starttls", { stepMs: 500 }));
  // Its own time, and not that of everything together, 3 seconds here.
  expect(performance.now() - began).toBeLessThan(2500);
  expect(stuck.message).toMatch(/securing the connection: it took too long$/u);
  const stop = new AbortController();
  const stopped = send(silent.port, "none", { signal: stop.signal });
  setTimeout(() => {
    stop.abort(new Error("Interrupted"));
  }, 50);
  await expect(stopped).rejects.toThrow(/^Interrupted$/u);
});

test("the last answer may take longer, and nothing goes on without end", async () => {
  const talk = ["220 hi", "250 AUTH LOGIN", "334 a", "334 b", "235 in"];
  const rest = ["250 a", "250 b", "354 go"];
  const slow = await scripted([...talk, ...rest, "250 taken"], false, (said) =>
    said === "250 taken" ? 700 : 0
  );
  await send(slow.port, "none", { stepMs: 500 });
  expect(slow.heard.at(7)).toMatch(/^Date: /u);
  // The email is there, and nobody knows whether it was taken.
  const mute = await scripted([...talk, ...rest]);
  const lost = await why(send(mute.port, "none", { stepMs: 300 }));
  expect(lost.message).toMatch(/giving the email: it took too long$/u);
  expect(lost.perhaps).toBeTruthy();
  // Each answer in time, and all of them together too late.
  const dragging = await scripted(
    [...talk, ...rest, "250 taken"],
    false,
    () => 160
  );
  const late = await why(send(dragging.port, "none", { stepMs: 200 }));
  expect(late.message).toMatch(/it took too long$/u);
});

test("nothing in a subject begins another header", async () => {
  const smtp = await fake({});
  const subject = "PopOS\r\nBcc: ana@example.com\r\n\r\nação";
  await send(smtp.port, "none", { email: { subject } });
  expect(smtp.mails[0]?.subject).toBe("PopOS??Bcc: ana@example.com????a??o");
  expect(smtp.mails[0]?.text).toBe(EMAIL.text);
});
