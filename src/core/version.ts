// The server's version: the one of the pages it sends and of their history.
import manifest from "../../package.json" with { type: "json" };

export const VERSION: string = manifest.version;
