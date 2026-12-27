// A site with git repositories over https, as the public ones are, with a
// certificate of its own (test/runner-docker.test.ts). It runs in a container of
// the boxes' image, which has git and openssl.
import { execFileSync, spawn } from "node:child_process";
import { randomFillSync } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer } from "node:https";
import type { Readable } from "node:stream";

const NAME = "git.example";
const ROOT = "/srv/git";
const PIECE = 10_000_000;
const KEY = "/srv/key.pem";
const CERT = "/srv/cert.pem";

const git = (args: readonly string[]): string =>
  execFileSync("git", args, { encoding: "utf-8", stdio: "pipe" }).trim();
const from = (name: string): string => `/srv/from/${name}`;

// These files, and so many of ten megabytes that don't get any smaller.
const add = (name: string, files: Record<string, string>, pieces = 0): void => {
  mkdirSync(from(name), { recursive: true });
  for (const [file, text] of Object.entries(files)) {
    writeFileSync(`${from(name)}/${file}`, text);
  }
  for (let n = 0; n < pieces; n += 1) {
    writeFileSync(`${from(name)}/${n}`, randomFillSync(Buffer.alloc(PIECE)));
  }
  git(["init", "--quiet", from(name)]);
  git(["-C", from(name), "add", "."]);
};

const publish = (name: string): void => {
  git(["-C", from(name), "commit", "--quiet", "--message", "first"]);
  git(["clone", "--quiet", "--bare", from(name), `${ROOT}/${name}.git`]);
};

for (const [key, value] of [
  // It looks for nothing alike in the large ones, which would take it longer
  // than sending them.
  ["core.bigFileThreshold", "1m"],
  ["core.compression", "0"],
  ["init.defaultBranch", "main"],
  ["user.email", `x@${NAME}`],
  ["user.name", "x"],
] as const) {
  git(["config", "--global", key, value]);
}
add("small", { hello: "from git\n" });
publish("small");
add("large", {}, 30);
publish("large");
add("huge", {}, 60);
publish("huge");

// Where git goes on to by itself: the machine's metadata, and a place that the
// installation refuses. One repository moved there, and another has a part there.
const ELSEWHERE = {
  inside: "https://169.254.169.254/x.git",
  listed: "https://listed.example/x.git",
};
const commit = git(["-C", from("small"), "rev-parse", "HEAD"]);
for (const [name, url] of Object.entries(ELSEWHERE)) {
  const part = `[submodule "part"]\n\tpath = part\n\turl = ${url}\n`;
  add(name, { ".gitmodules": part, hello: "from git\n" });
  const link = ["--add", "--cacheinfo", `160000,${commit},part`];
  git(["-C", from(name), "update-index", ...link]);
  publish(name);
}
const MOVED = new Map(
  Object.entries(ELSEWHERE).map(([name, url]) => [`moved-${name}.git`, url])
);

execFileSync(
  "openssl",
  [
    ..."req -x509 -newkey rsa:2048 -nodes -days 2".split(" "),
    "-subj",
    `/CN=${NAME}`,
    "-addext",
    `subjectAltName=DNS:${NAME}`,
    "-keyout",
    KEY,
    "-out",
    CERT,
  ],
  { stdio: "pipe" }
);

// What git's own program for this says: a head that isn't http's yet, and the
// rest as it is.
const answer = (said: Readable, res: ServerResponse): void => {
  let head = Buffer.alloc(0);
  const read = (piece: Buffer): void => {
    head = Buffer.concat([head, piece]);
    const end = head.indexOf("\r\n\r\n");
    if (end === -1) {
      return;
    }
    said.off("data", read).pause();
    for (const line of head.subarray(0, end).toString().split("\r\n")) {
      const at = line.indexOf(": ");
      const [name, value] = [line.slice(0, at), line.slice(at + 2)];
      if (name === "Status") {
        res.statusCode = Number(value.slice(0, 3));
      } else {
        res.setHeader(name, value);
      }
    }
    res.write(head.subarray(end + 4));
    said.pipe(res);
  };
  said.on("data", read);
};

const serve = (req: IncomingMessage, res: ServerResponse): void => {
  const at = new URL(req.url ?? "/", `https://${NAME}`);
  const first = at.pathname.split("/", 2)[1] ?? "";
  const to = MOVED.get(first);
  if (first === "private.git") {
    res.writeHead(401, { "www-authenticate": 'Basic realm="x"' }).end();
    return;
  }
  if (to !== undefined) {
    const rest = at.pathname.slice(first.length + 1);
    res.writeHead(302, { location: `${to}${rest}${at.search}` }).end();
    return;
  }
  const child = spawn("git", ["http-backend"], {
    env: {
      ...process.env,
      CONTENT_TYPE: req.headers["content-type"],
      GIT_HTTP_EXPORT_ALL: "1",
      GIT_PROJECT_ROOT: ROOT,
      GIT_PROTOCOL: String(req.headers["git-protocol"] ?? ""),
      HTTP_CONTENT_ENCODING: req.headers["content-encoding"],
      PATH_INFO: at.pathname,
      QUERY_STRING: at.search.slice(1),
      REQUEST_METHOD: req.method,
    },
    stdio: ["pipe", "pipe", "ignore"],
  });
  // Whoever asked may leave in the middle.
  child.stdin.on("error", () => {
    child.kill();
  });
  res.on("close", () => {
    child.kill();
  });
  req.pipe(child.stdin);
  answer(child.stdout, res);
};

const tls = { cert: readFileSync(CERT), key: readFileSync(KEY) };
createServer(tls, serve).listen(443, "0.0.0.0");
