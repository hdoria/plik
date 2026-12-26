// The operator's switch for the internet of the agents' computers
// (docs/agent-computers.md, "Ask for the internet"): only 1 turns it on, and
// the Compose file at the root hands the server what is in .env.
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { reachesInternet } from "../src/server/postgres-computers";

describe("the switch for the internet of the agents' computers", () => {
  it("is on with 1 alone", () => {
    expect(reachesInternet({ TUCANO_AGENT_NETWORK: "1" })).toBeTruthy();
    expect(reachesInternet({})).toBeFalsy();
    for (const value of ["", "0", "true", "yes", "on", " 1", "11"]) {
      expect(reachesInternet({ TUCANO_AGENT_NETWORK: value })).toBeFalsy();
    }
  });

  it("goes from .env to the server, and is off when it isn't there", () => {
    const compose = readFileSync(
      new URL("../docker-compose.yml", import.meta.url),
      "utf-8"
    );
    expect(compose).toMatch(
      /^ +TUCANO_AGENT_NETWORK: \$\{TUCANO_AGENT_NETWORK:-\}$/mu
    );
  });
});
