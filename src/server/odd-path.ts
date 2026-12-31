// Whether an address that somebody asks for says one thing to a proxy and
// another to this server. A rule that the proxy has for a path, such as whose
// address it writes in a header, then holds for another path than the one the
// request gets. No client of ours asks for one.
import type { Duplex } from "node:stream";

// A URL reads the first as a host, or a `\` as `/`.
const HOST = /^(?!\/(?!\/))|\\/u;
// Going back over an empty part goes further once the slashes are joined, which
// a proxy may do before.
const BACK = /\/(?:\.|%2e){1,2}(?:\/|$)/iu;

export const isOddPath = (asked = "/"): boolean => {
  const [path = ""] = asked.split(/[?#]/u, 1);
  return HOST.test(path) || (path.includes("//") && BACK.test(path));
};

// For a connection that asked to be a WebSocket, which nothing else answers.
export const refuseOddPath = (socket: Duplex): void => {
  socket.on("error", () => {
    socket.destroy();
  });
  socket.end(
    "HTTP/1.1 400 Bad Request\r\nconnection: close\r\ncontent-length: 0\r\n\r\n",
    () => {
      socket.destroy();
    }
  );
};
