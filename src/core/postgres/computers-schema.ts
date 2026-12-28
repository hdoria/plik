// The runners of 0091_agent_computers.sql (computers.ts). As in schema.ts,
// checks use PostgreSQL's spelling so the catalog test compares them exactly.
import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  pgTable,
  primaryKey,
  text,
  unique,
  uniqueIndex,
} from "drizzle-orm/pg-core";

const int8 = (name: string) => bigint(name, { mode: "number" });

export const runners = pgTable(
  "runners",
  {
    createdAt: int8("created_at").notNull(),
    id: text("id").primaryKey(),
    keyHash: text("key_hash").notNull(),
    name: text("name").notNull(),
    // 0112: when it was first seen with a way out to the internet.
    networkSeenAt: int8("network_seen_at"),
  },
  (t) => [
    unique("runners_key_hash_key").on(t.keyHash),
    check(
      "runners_name_check",
      sql.raw("((length(name) >= 1) AND (length(name) <= 40))")
    ),
    uniqueIndex("runners_by_name").on(sql.raw("lower(name)")),
  ]
);

// 0114: the copies of desktops' files to be erased, once their runner is there
// (desk-homes.ts).
export const deskErasures = pgTable(
  "desk_erasures",
  {
    agentId: text("agent_id").notNull(),
    askedAt: int8("asked_at").notNull(),
    ids: text("ids").array().notNull(),
    runnerId: text("runner_id").notNull(),
  },
  (t) => [
    primaryKey({
      columns: [t.runnerId, t.agentId],
      name: "desk_erasures_pkey",
    }),
    check("desk_erasures_ids_check", sql.raw("(cardinality(ids) >= 1)")),
  ]
);
