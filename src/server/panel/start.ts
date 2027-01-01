// Starts the panel, and the commands that say who may look at it and which
// servers it hears (docs/installations-panel.md).
import { once } from "node:events";
import path from "node:path";

import { NotSentError } from "../../../ops/smtp";
import { signInEmail } from "../../shared/sign-in-email";
import { mailConfig } from "../mail-config";
import type { MailConfig } from "../mail-config";
import {
  accessIn,
  AccessError,
  addServer,
  LINK_HOURS,
  linkFor,
  newKey,
  removePerson,
  removeServer,
} from "./access";
import { alarmOf, CHECK, forgetSilences, testEmail } from "./alarm";
import type { Alerts } from "./alarm";
import { panelDoor } from "./door";
import type { Logged } from "./door";
import { KeptError } from "./kept";
import { dropHalves, dropOthers } from "./records";

const HOUR = 3_600_000;

const USAGE = `Usage: node out/main/panel.js [command]

Without a command, runs the panel. Nobody comes in and no server is heard until one of these says so:

  server add <name>      a key for a server to tell how its installations are. It is shown this once
  server key <name>      another key for it. The one before stops now
  server remove <name>   its key stops now, and all that the panel has of it goes
  person link <name>     lets someone look: a link for one browser, good for ${LINK_HOURS} hour
  person remove <name>   takes them out of every browser now
  list                   the servers and the people
  email test             sends the address in PLIK_PANEL_ALERTS_TO a test
`;

// Said to whoever starts it, as it is.
export class StartError extends Error {
  override name = "StartError";
}

export interface Settings {
  // Without it nobody is told when a server goes quiet.
  alerts?: Alerts;
  folder: string;
  host: string;
  origin: string;
  port: number;
  timeZone: string;
}

const LOOPBACK = new Set(["127.0.0.1", "[::1]", "localhost"]);
function originOf(text: string): string {
  const url = URL.parse(text);
  const isSafe =
    url?.protocol === "https:" ||
    (url?.protocol === "http:" && LOOPBACK.has(url.hostname));
  if (!url || !isSafe || ![url.origin, `${url.origin}/`].includes(text)) {
    throw new StartError(
      "PLIK_PANEL_URL must be the address people open, with https:// and nothing after the name, like https://panel.example.com"
    );
  }
  return url.origin;
}

// What is wrong names the setting, and never repeats what it says.
function alertsOf(env: NodeJS.ProcessEnv): Alerts | undefined {
  let mail: MailConfig | undefined;
  try {
    mail = mailConfig(env);
  } catch (error) {
    throw new StartError(error instanceof Error ? error.message : "", {
      cause: error,
    });
  }
  const asked = env.PLIK_PANEL_ALERTS_TO?.trim() ?? "";
  if (!mail && asked === "") {
    return undefined;
  }
  if (!mail) {
    throw new StartError(
      "TUCANO_SMTP_HOST is missing: PLIK_PANEL_ALERTS_TO has an address to tell"
    );
  }
  const to = signInEmail(asked);
  if (to === undefined) {
    throw new StartError(
      "PLIK_PANEL_ALERTS_TO must be the address to tell, like ops@example.com"
    );
  }
  return { mail, to };
}

export function settingsOf(env: NodeJS.ProcessEnv): Settings {
  const set = (name: string, unset: string): string => {
    const value = env[name] ?? "";
    return value === "" ? unset : value;
  };
  const folder = set("PLIK_PANEL_DATA", "");
  if (!path.isAbsolute(folder)) {
    throw new StartError("PLIK_PANEL_DATA must be a folder's whole path");
  }
  const port = Number(set("PLIK_PANEL_PORT", "7337"));
  if (!Number.isInteger(port) || port < 0 || port > 65_535) {
    throw new StartError("PLIK_PANEL_PORT must be a port");
  }
  const timeZone = set("PLIK_PANEL_TZ", "UTC");
  try {
    new Intl.DateTimeFormat("en", { timeZone }).format(0);
  } catch {
    throw new StartError(
      "PLIK_PANEL_TZ must be a time zone, like America/Sao_Paulo"
    );
  }
  const alerts = alertsOf(env);
  return {
    ...(alerts === undefined ? {} : { alerts }),
    folder,
    host: set("PLIK_PANEL_HOST", "127.0.0.1"),
    origin: originOf(set("PLIK_PANEL_URL", "")),
    port,
    timeZone,
  };
}

export interface Running {
  close: () => Promise<void>;
  port: number;
}

export async function startPanel(
  settings: Settings,
  log: (line: Logged) => void,
  now: () => number = Date.now
): Promise<Running> {
  const { alerts, folder, host, origin, port, timeZone } = settings;
  const sweep = (): void => {
    dropOthers(
      folder,
      accessIn(folder).servers.map(({ id }) => id)
    );
  };
  // What can't be read stops the start, and is said.
  sweep();
  dropHalves(folder);
  const door = panelDoor({ folder, log, now, origin, timeZone });
  door.listen(port, host);
  await once(door, "listening");
  if (!alerts) {
    forgetSilences(folder);
    log({
      at: new Date(now()).toISOString(),
      what: "no email is set, so nobody is told when a server goes quiet",
    });
  }
  const alarm =
    alerts && alarmOf({ ...alerts, folder, log, now, origin, timeZone });
  const checks = setInterval(() => {
    void alarm?.check();
  }, CHECK);
  checks.unref();
  const timer = setInterval(() => {
    try {
      sweep();
    } catch {
      log({
        at: new Date(now()).toISOString(),
        what: "could not delete what is left of servers that were removed",
      });
    }
  }, HOUR);
  timer.unref();
  const bound = door.address();
  return {
    async close() {
      clearInterval(timer);
      clearInterval(checks);
      const closed = once(door, "close");
      door.close();
      door.closeAllConnections();
      await closed;
      await alarm?.close();
    },
    port: typeof bound === "object" && bound !== null ? bound.port : port,
  };
}

const listed = (names: string[]): string =>
  names.length === 0 ? "none" : names.toSorted().join(", ");

// What a command answers, or nothing when it isn't one.
export function obey(
  args: string[],
  { folder, origin }: Pick<Settings, "folder" | "origin">,
  now: number
): string | undefined {
  const [what = "", verb = "", name = "", ...more] = args;
  const keyLines = (key: string): string =>
    `Write these two lines in _alerts/panel.env on that server. The key is not shown again:\n\nPLIK_PANEL_URL=${origin}\nPLIK_PANEL_KEY=${key}\n`;
  const commands: Record<string, () => string> = {
    "person link": () =>
      `For ${name}, in one browser, for the next ${LINK_HOURS} hour:\n\n${origin}/enter#${linkFor(folder, name, now)}\n`,
    "person remove": () => {
      removePerson(folder, name);
      return `${name} is out of every browser\n`;
    },
    "server add": () => keyLines(addServer(folder, name, now)),
    "server key": () => keyLines(newKey(folder, name)),
    "server remove": () => {
      removeServer(folder, name);
      dropOthers(
        folder,
        accessIn(folder).servers.map(({ id }) => id)
      );
      return `${name} can tell nothing more, and what the panel had of it is gone\n`;
    },
  };
  if (what === "list" && verb === "") {
    const { people, servers } = accessIn(folder);
    return `Servers: ${listed(servers.map((one) => one.name))}\nPeople: ${listed(people.map((one) => one.name))}\n`;
  }
  const command = `${what} ${verb}`;
  return Object.hasOwn(commands, command) && name !== "" && more.length === 0
    ? commands[command]?.()
    : undefined;
}

async function tryEmail({ alerts }: Settings): Promise<string> {
  if (!alerts) {
    throw new StartError(
      "No email is set. docs/installations-panel.md says what PLIK_PANEL_ALERTS_TO and TUCANO_SMTP_HOST are"
    );
  }
  await testEmail(alerts);
  return `Sent a test to ${alerts.to}\n`;
}

export async function main(args: string[]): Promise<void> {
  if (args[0] === "--help") {
    process.stdout.write(USAGE);
    return;
  }
  try {
    const settings = settingsOf(process.env);
    if (args.length > 0) {
      const answer =
        args.join(" ") === "email test"
          ? await tryEmail(settings)
          : obey(args, settings, Date.now());
      if (answer === undefined) {
        process.stderr.write(USAGE);
        process.exitCode = 2;
      } else {
        process.stdout.write(answer);
      }
      return;
    }
    const running = await startPanel(settings, (line) => {
      process.stdout.write(`${JSON.stringify(line)}\n`);
    });
    const stop = (): void => {
      void running.close();
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  } catch (error) {
    const why =
      error instanceof StartError ||
      error instanceof NotSentError ||
      error instanceof AccessError ||
      error instanceof KeptError
        ? error.message
        : String(error);
    process.stderr.write(`${why}\n`);
    process.exitCode = 1;
  }
}
