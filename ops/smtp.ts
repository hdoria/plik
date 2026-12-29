// One email to one address, through the operator's SMTP server. The commands of
// a host run in a clone without packages (docs/new-client.md), and the curl of
// some systems has no SMTP, so this speaks the little of it that one email
// needs. Nothing is said before TLS with a certificate that checks out, unless
// the server is on this same machine.
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { connect, isIP } from "node:net";
import type { Socket } from "node:net";
import { connect as connectTls } from "node:tls";

import type { MailConfig } from "../src/server/mail-config";

const STEP_MS = 30_000;
// How many steps' time the last answer may take. A server looks for viruses and
// spam before it, and one given up on may have delivered: the next run would
// send the same again, and so would every other.
const LAST = 4;
// And everything together.
const WHOLE = 6;
const LONGEST_REPLY = 65_536;
const LATE = "it took too long";

export interface Email {
  subject: string;
  text: string;
  to: string;
}

export interface Sending {
  // For an authority that this host doesn't know, in tests.
  ca?: string;
  signal: AbortSignal;
  // How long each step may take: 30 seconds unless a test says less.
  stepMs?: number;
}

export class NotSentError extends Error {
  override name = "NotSentError";
  // The server had the whole email, and its answer was lost.
  readonly perhaps: boolean;

  constructor(why: string, perhaps = false, options?: ErrorOptions) {
    super(why, options);
    this.perhaps = perhaps;
  }
}

interface Talk {
  // Whether the server said something that nobody asked for.
  ahead: () => boolean;
  reply: (ms: number) => Promise<string>;
  stop: () => void;
}

// "250-" says that more lines come, and "250 " is the last one.
const REPLY = /^(?:\d{3}-[^\n]*\n)*\d{3}(?: [^\n]*)?\r?\n/u;

// Says so when what it waits for doesn't come in time.
async function inTime(
  ms: number,
  wait: (signal: AbortSignal) => Promise<void>
): Promise<void> {
  const late = AbortSignal.timeout(ms);
  try {
    await wait(late);
  } catch (error) {
    throw late.aborted ? new NotSentError(LATE) : error;
  }
}

function talkOver(socket: Socket): Talk {
  const news = new EventTarget();
  let heard = "";
  let ended: Error | undefined;
  const hear = (chunk: Buffer): void => {
    heard += chunk.toString("latin1");
    news.dispatchEvent(new Event("more"));
  };
  const end = (error: Error): void => {
    ended ??= error;
    news.dispatchEvent(new Event("more"));
  };
  socket.on("data", hear);
  // One that fails later must not end the command, so this one always stays.
  socket.on("error", end);
  socket.on("close", () => {
    end(new NotSentError("it hung up"));
  });
  const whole = async (signal: AbortSignal): Promise<string> => {
    const [found] = REPLY.exec(heard) ?? [];
    if (found !== undefined) {
      return found;
    }
    if (ended !== undefined) {
      throw ended;
    }
    if (heard.length >= LONGEST_REPLY) {
      throw new NotSentError("its answer never ended");
    }
    await once(news, "more", { signal });
    return await whole(signal);
  };
  return {
    ahead: () => heard !== "",
    reply: async (ms) => {
      let reply = "";
      await inTime(ms, async (signal) => {
        reply = await whole(signal);
      });
      heard = heard.slice(reply.length);
      return reply;
    },
    stop: () => {
      socket.off("data", hear);
    },
  };
}

// The code alone: what a server or a certificate says can have anything in it.
function whyOf(error: unknown): string {
  if (error instanceof NotSentError) {
    return error.message;
  }
  const code =
    error instanceof Error && "code" in error ? String(error.code) : "";
  return /^[A-Z][A-Z0-9_]{1,60}$/u.test(code) ? code : "it failed";
}

// "535 5.7.8", without the words after it.
const answered = (reply: string): string =>
  /^\d{3}(?: \d\.\d{1,3}\.\d{1,3}\b)?/u.exec(
    reply.trimEnd().split("\n").at(-1) ?? ""
  )?.[0] ?? "something else";

const base64 = (text: string): string => Buffer.from(text).toString("base64");

function written(from: string, { subject, text, to }: Email): string {
  return [
    `Date: ${new Date().toUTCString().replace("GMT", "+0000")}`,
    `From: PopOS <${from}>`,
    `To: <${to}>`,
    // Nothing in it can begin another header.
    `Subject: ${subject.replaceAll(/[^ -~]/gu, "?").slice(0, 200)}`,
    `Message-ID: <${randomUUID()}@${from.slice(from.indexOf("@") + 1)}>`,
    "Auto-Submitted: auto-generated",
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=utf-8",
    "Content-Transfer-Encoding: base64",
    "",
    // No line of it can be the dot that ends the email.
    ...(base64(text).match(/.{1,76}/gu) ?? []),
    ".",
  ].join("\r\n");
}

export async function sendEmail(
  config: MailConfig,
  email: Email,
  { ca, signal, stepMs = STEP_MS }: Sending
): Promise<void> {
  signal.throwIfAborted();
  const { from, host, password = "", port, security, user = "" } = config;
  const limit = AbortSignal.any([signal, AbortSignal.timeout(stepMs * WHOLE)]);
  const checked = {
    host,
    minVersion: "TLSv1.2",
    rejectUnauthorized: true,
    // An address is no name to ask for. It is checked all the same.
    ...(isIP(host) === 0 ? { servername: host } : {}),
    ...(ca === undefined ? {} : { ca }),
  } as const;
  let socket: Socket =
    security === "tls"
      ? connectTls({ ...checked, port })
      : connect({ host, port });
  let talk = talkOver(socket);
  let step = "connecting";
  let perhaps = false;
  const stop = (): void => {
    socket.destroy(new NotSentError(LATE));
  };
  limit.addEventListener("abort", stop);

  const expect = async (wanted: string, ms = stepMs): Promise<string> => {
    const reply = await talk.reply(ms);
    if (!reply.startsWith(wanted)) {
      perhaps = false;
      throw new NotSentError(`it answered ${answered(reply)}`);
    }
    return reply;
  };
  const say = async (
    line: string,
    wanted: string,
    ms?: number
  ): Promise<string> => {
    socket.write(`${line}\r\n`);
    return await expect(wanted, ms);
  };
  const hello = async (): Promise<string> =>
    await say("EHLO [127.0.0.1]", "250");

  const secure = async (): Promise<void> => {
    step = "securing the connection";
    await say("STARTTLS", "220");
    // What came before TLS could be anyone's.
    if (talk.ahead()) {
      throw new NotSentError("it said more than it was asked");
    }
    talk.stop();
    const over = connectTls({ ...checked, socket });
    socket = over;
    talk = talkOver(over);
    await inTime(stepMs, async (late) => {
      await once(over, "secureConnect", { signal: late });
    });
  };

  const signIn = async (offered: string): Promise<void> => {
    step = "signing in";
    const ways = (
      /^250[ -]AUTH[ =](?<ways>.*)$/imu.exec(offered)?.groups?.ways ?? ""
    )
      .toUpperCase()
      .split(/\s+/u);
    if (ways.includes("PLAIN")) {
      await say(`AUTH PLAIN ${base64(`\0${user}\0${password}`)}`, "235");
    } else if (ways.includes("LOGIN")) {
      await say("AUTH LOGIN", "334");
      await say(base64(user), "334");
      await say(base64(password), "235");
    } else {
      throw new NotSentError("it takes neither PLAIN nor LOGIN");
    }
  };

  try {
    await expect("220");
    let offered = await hello();
    if (security === "starttls") {
      await secure();
      offered = await hello();
    }
    if (config.user !== undefined) {
      await signIn(offered);
    }
    step = "giving the sender";
    await say(`MAIL FROM:<${from}>`, "250");
    step = "giving the address";
    // Or 251, when the server passes it on.
    await say(`RCPT TO:<${email.to}>`, "25");
    step = "giving the email";
    await say("DATA", "354");
    perhaps = true;
    await say(written(from, email), "250", stepMs * LAST);
    const sent = socket;
    sent.end("QUIT\r\n", () => {
      sent.destroy();
    });
  } catch (error) {
    socket.destroy();
    signal.throwIfAborted();
    throw new NotSentError(
      `${host}:${port}, ${step}: ${whyOf(error)}`,
      perhaps,
      { cause: error }
    );
  } finally {
    limit.removeEventListener("abort", stop);
  }
}
