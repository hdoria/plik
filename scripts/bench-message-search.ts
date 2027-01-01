// What a message search (Ctrl+K) costs on PostgreSQL in a large installation, with made-up messages: how long the
// person waits, and for how much of it the server's process is busy, when it answers nobody else.
//   npx -y tsx@4.23.16 scripts/bench-message-search.ts [messages, default 20000] [short|long] [rounds, default 15]
// Needs Docker. POSTGRES_EMBEDDED=1 measures the embedded database instead, in a process of its own. Run it on two
// commits to compare them. It prints times and nothing of a message, and no test depends on them.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";

import { Pool } from "pg";

import { searchMessages } from "../src/core/postgres/history";
import {
  cleanProof,
  connection,
  defaultRevocations,
  discardRevocations,
  FIXTURE,
  loadProof,
  prepareProof,
  startInstallation,
} from "../test/helpers/postgres-proof";

const messages = Number(process.argv[2] ?? 20_000);
const size = process.argv[3] ?? "short";
const rounds = Number(process.argv[4] ?? 15);
if (!(messages > 0 && rounds > 0) || !["short", "long"].includes(size)) {
  throw new Error(
    "Usage: bench-message-search.ts [messages] [short|long] [rounds]"
  );
}
const CHANNELS = 40;
const NOW = Date.UTC(2026, 5, 1);
// All within the days a search looks at, however many they are.
const DAYS = 170;

// The same sentences on every run.
let seed = 1614;
function random(below: number): number {
  seed = (seed * 48_271) % 2_147_483_647;
  return seed % below;
}
const WORDS =
  "a as até com da de do e em então é fazer já mais não no o os para por que se sem também um uma agenda amanhã análise arquivo café cliente código configuração conta decisão dúvida equipe horário informação lançamento manhã mês número opção orçamento página pedido período preço próximo relação resposta reunião revisão semana situação solução técnico versão vídeo".split(
    " "
  );
const ENDS = [".", ".", ".", "!", "?", "…", " ✅", " — ok."];
function sentence(): string {
  const words = Array.from(
    { length: 8 + random(12) },
    () => WORDS[random(WORDS.length)]
  );
  // One sentence in 12 has the word that is searched for as a common one.
  if (random(12) === 0) {
    words[3] = "relatório";
  }
  const said = words.join(" ");
  return said.charAt(0).toUpperCase() + said.slice(1) + ENDS[random(8)];
}
const sentences = Array.from({ length: 997 }, sentence);

const SEARCHES: [string, string][] = [
  ["common, with accent", "relatório"],
  ["common, without", "relatorio"],
  ["rare, with accent", "girândola"],
  ["rare, without", "girandola"],
  ["absent, with accent", "pêssego"],
  ["absent, without", "pessego"],
  ["another alphabet", "отчёт"],
];

async function fill(admin: Pool): Promise<void> {
  await admin.query(
    `INSERT INTO conversations (id, kind, name, created_at)
     SELECT 'bench-' || i, 'channel', 'bench-' || i, 1 FROM generate_series(1, $1::int) i`,
    [CHANNELS]
  );
  // A third of them in one channel. One in 4,000 has the rare word, and one in 10 the pages its agent read.
  await admin.query(
    `INSERT INTO messages (id, conversation_id, author_kind, author_id, text, at, web_pages)
     SELECT md5(i::text)::uuid::text, CASE i % 3 WHEN 0 THEN $2 ELSE 'bench-' || 1 + i % $3::int END, CASE WHEN i % 10 = 0 THEN 'agent' ELSE 'person' END, $4,
       (SELECT string_agg(($5::text[])[1 + (i::bigint * 7919 + n * 104729 + i / 997) % 997], ' ' ORDER BY n)
          FROM generate_series(1, $6::int + i % 3) n) || CASE i % 4000 WHEN 7 THEN ' A girândola chegou.' ELSE '' END,
       $7::bigint - i * ($8::bigint / $1::int),
       CASE i % 10 WHEN 0 THEN ARRAY(SELECT 'https://example.com/' || md5((i * n)::text) FROM generate_series(1, 8) n) END
     FROM generate_series(1, $1::int) i`,
    [
      messages,
      FIXTURE.general,
      CHANNELS,
      FIXTURE.owner,
      sentences,
      size === "long" ? 24 : 1,
      NOW,
      DAYS * 86_400_000,
    ]
  );
  await admin.query("VACUUM ANALYZE messages");
}

// The shortest time that this part of them didn't pass.
function at(times: number[], part: number): string {
  const enough = times.filter(
    (one) => times.filter((each) => each <= one).length >= times.length * part
  );
  return Math.min(...enough).toFixed(1);
}
const line = (cells: string[]): string => `| ${cells.join(" | ")} |`;

async function measure(pool: Pool): Promise<void> {
  const cases = [undefined, FIXTURE.general].flatMap((conversationId) =>
    SEARCHES.map(([name, q]) => ({
      busy: [] as number[],
      conversationId,
      found: 0,
      name,
      q,
      waited: [] as number[],
    }))
  );
  // One round more, which doesn't count: it warms the database and the process.
  for (let round = 0; round <= rounds; round += 1) {
    for (const one of cases) {
      const { conversationId, q } = one;
      const before = performance.eventLoopUtilization();
      const start = performance.now();
      // One at a time: each is measured alone.
      // oxlint-disable-next-line no-await-in-loop
      const hits = await searchMessages(
        pool,
        { id: FIXTURE.owner },
        { q, ...(conversationId === undefined ? {} : { conversationId }) },
        NOW + 1
      );
      const waited = performance.now() - start;
      const { active } = performance.eventLoopUtilization(before);
      one.found = hits.length;
      if (round > 0) {
        one.waited.push(waited);
        one.busy.push(active);
      }
    }
  }
  console.log(
    line(["where", "search", "found", "wait p50", "p95", "busy p50", "p95"])
  );
  console.log(line(["---", "---", "--:", "--:", "--:", "--:", "--:"]));
  for (const { busy, conversationId, found, name, waited } of cases) {
    console.log(
      line([
        conversationId === undefined ? "everywhere" : "one channel",
        name,
        String(found),
        at(waited, 0.5),
        at(waited, 0.95),
        at(busy, 0.5),
        at(busy, 0.95),
      ])
    );
  }
}

const root = path.join(mkdtempSync(path.join(tmpdir(), "bench-search-")), "db");
try {
  await prepareProof(root);
  const [installation] = loadProof(root);
  if (installation === undefined) {
    throw new Error("The installation was not made");
  }
  const admin = new Pool(connection(installation, "admin"));
  await fill(admin);
  await admin.end();
  const pool = await startInstallation(installation);
  const where = process.env.POSTGRES_EMBEDDED === "1" ? "embedded" : "server";
  console.log(
    `${messages} ${size} messages, ${rounds} rounds, ${where}, milliseconds`
  );
  await measure(pool);
  await pool.end();
} finally {
  await cleanProof(root);
  discardRevocations(defaultRevocations(root));
}
