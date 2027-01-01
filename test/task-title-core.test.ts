// A change to a to-do that leaves its title out, on the SQLite core (saveTask in src/core/index.ts): it keeps the one there
// is, which another device may have changed. test/postgres-tasks.test.ts asks the same of PostgreSQL. Made-up to-dos.
import { beforeAll, describe, expect, it } from "vitest";

import type { Task } from "../src/shared/types";
import { bootCore } from "./helpers/core";
import type { Client } from "./helpers/core";

let ana: Client;
const save = async (task: object): Promise<Task> =>
  await ana.call<Task>("saveTask", { task });

describe("a to-do saved without its title, on SQLite", () => {
  beforeAll(async () => {
    const core = await bootCore({ server: true });
    ana = core.connect();
  }, 60_000);

  it("keeps the one it has, and a new one needs its own", async () => {
    const { id } = await save({ title: "Water the garden" });
    await save({ id, title: "Water it all" });
    await expect(save({ id, notes: "Both sides." })).resolves.toMatchObject({
      notes: "Both sides.",
      title: "Water it all",
    });
    const refused = [
      { id, title: "" },
      { id, title: " " },
      { id, title: null },
      { id, title: 5 },
      { notes: "Both sides." },
    ];
    await Promise.all(
      refused.map(async (task) => {
        await expect(save(task)).rejects.toThrow("Escreva o que é pra fazer.");
      })
    );
    await expect(ana.call<Task[]>("tasks")).resolves.toMatchObject([
      { id, title: "Water it all" },
    ]);
  });
});
