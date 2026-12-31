// PostgreSQL inside the server's own process (PGlite), in a folder: what one person's computer runs on, with nothing to
// install (docs/adr/0028). The rest of the server doesn't know it: `connection` goes where an installation's does.
import type { PoolConfig } from "pg";

import { DatabaseConnection } from "./connection";
import { Engine } from "./engine";
import { hasDatabase, lockFolder, putInPlace, realFolder } from "./folder";
import { Session, TURN_MS } from "./session";
import { Upkeep } from "./upkeep";

export interface EmbeddedOptions {
  // Whether a write waits for the disk. Only a test that throws the folder away says no.
  sync?: boolean;
  // How long a connection waits for another's transaction.
  turnMs?: number;
}

// Beside its place, and there only once it is whole: a computer that turns off in the middle leaves no half of one. Its
// thread ends here too, which gives back the several times more memory that making a database takes.
async function makeDatabase(folder: string, sync: boolean): Promise<void> {
  await putInPlace(
    folder,
    async (making) => {
      const engine = new Engine({ folder: making, sync });
      await engine.start();
      await engine.close();
    },
    sync
  );
}

export class EmbeddedDatabase {
  readonly connection: PoolConfig;
  readonly session: Session;
  private closing: Promise<void> | undefined;
  private readonly unlock: () => void;
  private readonly upkeep: Upkeep;

  private constructor(engine: Engine, unlock: () => void, turnMs = TURN_MS) {
    this.unlock = unlock;
    this.session = new Session(engine, turnMs);
    this.upkeep = new Upkeep(this.session);
    this.connection = {
      // One slow query keeps every connection of a pool, so whoever waits for one waits as long as for a turn.
      connectionTimeoutMillis: turnMs,
      ssl: false,
      // Called for each connection of a pool.
      stream: () => new DatabaseConnection(this.session),
    };
  }

  // The folder is this process's from here until `close`, and made when there is none.
  static async open(
    at: string,
    { sync = true, turnMs }: EmbeddedOptions = {}
  ): Promise<EmbeddedDatabase> {
    const folder = realFolder(at);
    const unlock = await lockFolder(folder);
    try {
      if (!hasDatabase(folder)) {
        await makeDatabase(folder, sync);
      }
      const engine = new Engine({ folder, sync });
      await engine.start();
      return new EmbeddedDatabase(engine, unlock, turnMs);
    } catch (error) {
      unlock();
      throw error;
    }
  }

  // After the pools have ended. Asked again, it is the same close.
  async close(): Promise<void> {
    this.closing ??= this.end();
    await this.closing;
  }

  private async end(): Promise<void> {
    this.upkeep.stop();
    try {
      await this.session.end();
    } finally {
      this.unlock();
    }
  }
}
