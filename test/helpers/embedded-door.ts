// A process with an embedded database behind a port of this computer, for the tests (embedded-postgres.ts). Node runs
// it as it is: `node embedded-door.ts <folder> <port>`. It says the port once it answers there, and ends, with the
// database put away, when what started it lets go of its input.
import { once } from "node:events";
import { registerHooks } from "node:module";
import { createServer } from "node:net";
import type { Socket } from "node:net";

// The project's own files name each other without the extension.
registerHooks({
  resolve(name, context, next) {
    const bare =
      context.parentURL?.endsWith(".ts") === true &&
      /^\.{1,2}\/(?:.*\/)?[^./]+$/u.test(name);
    return next(bare ? `${name}.ts` : name, context);
  },
});

const [folder, port] = process.argv.slice(2);
if (folder === undefined || port === undefined) {
  throw new Error("a folder and a port, please");
}
const { DatabaseConnection } =
  await import("../../src/core/postgres/embedded/connection");
const { EmbeddedDatabase } =
  await import("../../src/core/postgres/embedded/database");

const database = await EmbeddedDatabase.open(folder, {
  sync: false,
  // Longer is a test that has two transactions wait for each other. A server that has a lock of its own on the database
  // gives up on it after 10 s without an answer (src/server/instance-lock.ts), which isn't for a slow computer to cause.
  turnMs: 12_000,
});
const sockets = new Set<Socket>();
const door = createServer((socket) => {
  const connection = new DatabaseConnection(database.session);
  sockets.add(socket);
  socket.setNoDelay(true);
  socket.on("error", () => {
    connection.destroy();
  });
  socket.on("close", () => {
    sockets.delete(socket);
    connection.destroy();
  });
  connection.on("error", () => {
    socket.destroy();
  });
  socket.pipe(connection).pipe(socket);
});
door.listen(Number(port), "127.0.0.1");
await once(door, "listening");
const at = door.address();
process.stdout.write(
  `${typeof at === "object" && at !== null ? at.port : ""}\n`
);

process.stdin.resume();
await once(process.stdin, "close");
door.close();
for (const socket of sockets) {
  socket.destroy();
}
await database.close();
process.exit();
