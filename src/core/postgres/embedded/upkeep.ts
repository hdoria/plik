// What the helpers of a PostgreSQL server do in the background, and PGlite, alone in its session, never does:
// checkpoints, without which the log of changes only grows, and VACUUM and ANALYZE.
import { codeOf } from "../installation";
import { NO_TURN } from "./session";
import type { Session } from "./session";

const CHECKPOINT_AT = 128 * 1024 * 1024;
const LOOK_EVERY_MS = 1000;
const TIDY_EVERY_MS = 60_000;

const GROWN =
  "SELECT pg_wal_lsn_diff(pg_current_wal_insert_lsn(), redo_lsn)::float8 AS grown FROM pg_control_checkpoint()";
// PostgreSQL's own rule for when, with its own numbers (Routine Vacuuming, in its manual). No table here has others.
const DUE = `
SELECT format('%s %I.%I', what, s.schemaname, s.relname) AS statement
FROM pg_stat_user_tables s JOIN pg_class c ON c.oid = s.relid,
  LATERAL (SELECT greatest(c.reltuples, 0)::float8 AS live) l,
  LATERAL (SELECT concat_ws(' ',
    CASE WHEN n_dead_tup > 50 + 0.2 * live OR n_ins_since_vacuum > 1000 + 0.2 * live OR age(c.relfrozenxid) > 200000000 THEN 'VACUUM' END,
    CASE WHEN n_mod_since_analyze > 50 + 0.1 * live THEN 'ANALYZE' END) AS what) w
WHERE what <> ''`;

export class Upkeep {
  private readonly checkpointAt: number;
  private busy = false;
  private nextLook = 0;
  private readonly session: Session;
  private readonly timer: NodeJS.Timeout;
  private stopped = false;

  constructor(session: Session, checkpointAt = CHECKPOINT_AT) {
    this.session = session;
    this.checkpointAt = checkpointAt;
    session.used = () => {
      void this.look();
    };
    this.timer = setInterval(() => {
      void this.trying("cleaning", async () => {
        await this.tidy();
      });
    }, TIDY_EVERY_MS);
    this.timer.unref();
  }

  stop(): void {
    this.stopped = true;
    clearInterval(this.timer);
  }

  // Called after each use, so a database nobody uses is left alone.
  private async look(): Promise<void> {
    const now = performance.now();
    if (this.busy || this.stopped || now < this.nextLook) {
      return;
    }
    this.busy = true;
    this.nextLook = now + LOOK_EVERY_MS;
    await this.trying("a checkpoint", async () => {
      const [size] = await this.session.alone(GROWN);
      if (Number(size?.grown) >= this.checkpointAt) {
        await this.session.alone("CHECKPOINT");
      }
    });
    this.busy = false;
  }

  // Each statement takes its own turn, so a person waits for one table at most.
  async tidy(): Promise<void> {
    await this.session.alone("SELECT pg_stat_force_next_flush()");
    for (const { statement } of await this.session.alone(DUE)) {
      if (this.stopped) {
        return;
      }
      // oxlint-disable-next-line eslint/no-await-in-loop -- one table after the other
      await this.session.alone(String(statement));
    }
  }

  private async trying(what: string, work: () => Promise<void>): Promise<void> {
    try {
      await work();
    } catch (error) {
      // Somebody has the database for now: the next time will do.
      if (!this.stopped && codeOf(error) !== NO_TURN) {
        // oxlint-disable-next-line no-console -- the server's log is its output
        console.error(
          `[server] ${what} of the embedded database failed:`,
          codeOf(error)
        );
      }
    }
  }
}
