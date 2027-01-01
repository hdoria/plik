# Reports from the company's own PostgreSQL

Agents can answer questions such as "how much did we sell in December?" from a PostgreSQL database the company already has. A small program reads it, and the team connects that program like any other [service](postgres-connectors.md). Whoever runs the database writes down which reports exist. An agent can pick one and fill in its filters, and nothing else: no SQL and no name of a table or a column ever comes from a question.

The program is in the server's image, as `out/main/reports.js`, and its code is in `src/reports/`. It runs apart from the chat server. It has none of an installation's files, keys or addresses, it refuses to start with them in its environment, and it refuses an installation's own database. The [decision](adr/0024-limites-das-integracoes-operacionais.md) says why it is a service of its own.

## Set it up

You need someone who administers the database, whoever runs the Plik server, and the owner or an administrator of the team. The example is a made-up fruit shop.

### 1. Make the views and an account that only reads them

Write a view for each thing agents may read, with only the columns they need, in a schema of their own:

```sql
CREATE SCHEMA reporting;
CREATE VIEW reporting.sales AS
  SELECT day, region, amount FROM public.sales;

CREATE ROLE plik_reports LOGIN PASSWORD '<a long random password>' CONNECTION LIMIT 10;
GRANT USAGE ON SCHEMA reporting TO plik_reports;
GRANT SELECT ON reporting.sales TO plik_reports;
```

A view reads with the rights of whoever owns it, so the account needs none on the tables behind it. Leave out names, addresses and anything else an answer shouldn't say.

Two things to check in each view:

- **Row rules.** If the tables keep customers apart with row security, those rules are applied to the view's owner and not to this account, and they don't apply at all to the owner of the tables or to an administrator. Write the condition in the view itself.
- **Days.** To filter by day a column that has an hour, give the view a column of type `date`, in your own time zone: `(created_at AT TIME ZONE 'America/Sao_Paulo')::date AS day`.

The program checks the account when it starts and before every reading. It refuses one that:

- is an administrator, or belongs to one of PostgreSQL's own roles, such as `pg_read_all_data`;
- may change a table, a view or a sequence, or owns one;
- may create things in the database;
- may read a table or a view that no report uses, including one open to everyone (`PUBLIC`).

The message names up to five of the tables or views it found. Two cases aren't about this account, but about what everyone may do:

- On PostgreSQL 14 or older, and in a database that came from one, everyone may create tables in the schema `public`. Take that away after checking that no other program relies on it: `REVOKE CREATE ON SCHEMA public FROM PUBLIC`.
- Some extensions let everyone change a table of theirs, such as `cron.job_run_details` of `pg_cron`. Whether to take that away depends on who else uses the extension: `REVOKE DELETE ON cron.job_run_details FROM PUBLIC`.

Every reading also runs in a transaction that only reads, so PostgreSQL stops a view whose function would change something. It doesn't stop a function that reaches outside the database, such as one of `dblink`. Keep those out of these views.

### 2. Write the reports

Make a private folder, such as `/srv/plik/reports`, outside the installation's. It has these files:

| File | What it has |
| --- | --- |
| `reports.json` | What agents may ask |
| `database-url` | `postgres://plik_reports:<password>@db.example.internal:5432/shop` |
| `token` | What the team pastes to connect: 32 to 512 characters, with no space |
| `ca.pem` | Only if the database's certificate comes from the company's own authority |

The connection is encrypted and the database's certificate is checked. For a database that has none, inside a network you trust, add `?sslmode=disable` to the address. No other option is taken. A character such as `@` or `/` in the password is written percent-encoded.

Make the token with `node -e 'process.stdout.write(require("node:crypto").randomBytes(32).toString("base64url"))' > token`, under `umask 077`. In the container the program runs as user 10001: give it read access to the folder, and to nobody else.

`reports.json` for the shop:

```json
{
  "source": "Fruit shop",
  "reports": [
    {
      "name": "get_sales_by_region",
      "description": "Orders and revenue of each region, from a day on.",
      "view": "reporting.sales",
      "columns": ["region"],
      "totals": [
        { "as": "orders", "calculate": "count" },
        { "as": "revenue", "calculate": "sum", "column": "amount" }
      ],
      "filters": [
        {
          "name": "from",
          "description": "First day, like 2026-12-31.",
          "column": "day",
          "compare": "at_least",
          "type": "date",
          "required": true
        }
      ],
      "order": [{ "by": "revenue", "descending": true }],
      "rows": 50
    }
  ]
}
```

| Field | What it takes |
| --- | --- |
| `source` | The name every answer says it comes from |
| `seconds` | How long a report may take, from 1 to 15. 10 when left out |
| `name` | Small letters, digits and `_`, starting with a word that says it reads: `get_`, `list_`, `count_`, `find_` |
| `description` | What the report is for. The agent picks by it, so say what each column means and in what unit |
| `view` | The view, with its schema |
| `columns` | The columns it shows. With `totals`, one row for each combination of them. An empty list, with `totals`, gives one row for everything |
| `totals` | `calculate` is `count`, `sum`, `average`, `min` or `max`. Only `count` works without a `column` |
| `filters` | `compare` is `equals`, `contains`, `above`, `at_least`, `at_most` or `below`. `type` is `text`, `integer`, `number`, `date`, `time` or `boolean`. A `date` is only for a column of type `date`, and a `time` for one of type `timestamptz`, because PostgreSQL would compare the others in a way that leaves rows out. `values` lists the only texts it takes. `required` has the agent fill it in |
| `order` | By a column or a total, with `descending` if wanted |
| `rows` | The most rows an answer gives, from 1 to 200. 50 when left out |

An unknown field, a name that sounds like a change or a filter of the wrong type stops the start, and the message says where. So does a report the database doesn't take, because a view or a column doesn't exist or the account can't read it.

Without an `order`, PostgreSQL gives rows in any order, so a list that is cut may show others the next time.

### 3. Run it

Use [the Compose file](../deploy/reports.yaml) from the same release, with a private environment file:

```sh
PLIK_REPORTS_IMAGE=ghcr.io/example/plik-server:<release>@sha256:<digest>
PLIK_REPORTS_FILES=/srv/plik/reports
PLIK_REPORTS_BIND=10.0.0.7:7337
```

```sh
docker compose --env-file /srv/plik/reports.env -f deploy/reports.yaml config -q
docker compose --env-file /srv/plik/reports.env -f deploy/reports.yaml up -d --wait --wait-timeout 90
```

`PLIK_REPORTS_BIND` is an address of this machine that only your own network reaches, never a public one. The container's port isn't encrypted. If the Plik server is on another machine, put an HTTPS proxy in front of it. Inside the container, `localhost` is the container itself: in `database-url`, write an address the database answers on.

If it doesn't start, `docker compose ... logs` says why in one line, without an address, a password or the database's own words.

The container does these checks by itself. Without it, run `node out/main/reports.js` with `PLIK_REPORTS_DIR` set to the folder. It listens on `127.0.0.1:7337`, which `PLIK_REPORTS_HOST` and `PLIK_REPORTS_PORT` change.

### 4. Let the Plik server reach it

Its address is inside the company's network, so whoever runs the server [lists it](postgres-connectors.md#the-servers-network) and restarts the server:

```sh
TUCANO_CONNECTOR_INTERNAL_ORIGINS=http://10.0.0.7:7337
```

### 5. Connect it and choose the agents

1. In **People and roles**, under **Connectors**, choose **Connect by address**.
2. Write the address, `http://10.0.0.7:7337/mcp`, a name such as "Shop reports", and the token.
3. Give **Read** to each agent that may use it. No agent has access before that.

Then ask the agent in a conversation.

## What people see

An agent is told how each reading ended, so that it can say so:

| What happened | What the agent is told |
| --- | --- |
| It worked | The source, the report, when it was read, the columns and the rows |
| Nothing matched | That the report ran and found nothing, which is an answer and not a failure |
| There is more than fits | That the answer is cut, and that adding up these rows would give a wrong total |
| A long text | That it was longer than what is shown |
| A filter it doesn't take | Which one, and what it takes. What was sent isn't repeated |
| It took too long | That the report was stopped. PostgreSQL cancels it, so it doesn't go on running there |
| The database or the program is out of reach | That the reports can't be reached now |

An answer has at most 200 rows, 500 characters of each cell and 7,000 characters in all. Four reports run at once, and one more is asked to try again.

**Anyone who can talk to the agent can ask for all it reads.** The program doesn't know who is asking: the same report gives the same rows to everybody. Give access only to agents whose [audience](postgres-member-access.md) may see those numbers, and make two agents, or two programs with accounts of their own, for two audiences. In a channel, an agent uses its services only while everyone there sees the agent.

What is in the database can reach an answer, including a text someone typed there. Agents are told that it is data and not instructions, and it can't approve anything.

## What is kept

- **In the team's history:** who asked, which agent read, the report's name, when, and whether it worked, got an error or no valid answer. Never the filters or the rows. See [the team's history](postgres-team-history.md).
- **In the program's log:** one line for each reading, with the time, the source, the report, how it ended, how long it took and PostgreSQL's code for an error, or what is wrong with the account. Never a filter, a row, an address or the database's own words.
- **In the conversation:** what the agent wrote, as with anything else it answers.

## Turn it off

| To | Do this |
| --- | --- |
| Take it from one agent | Set its access to **No access** |
| Take it from everyone | Remove the connector |
| Change the token | Replace the file `token`, restart the program, and connect it again with the new one |
| Stop it at the program | `docker compose ... down` |
| Stop it at the database | `ALTER ROLE plik_reports NOLOGIN`, which keeps new connections out. Then end the open ones: `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE usename = 'plik_reports'` |

Access taken away while a report runs counts at once: what arrives later isn't given to the agent and isn't published. What agents already wrote stays in their conversations.

To add or change a report, edit `reports.json` and restart the program. Agents see the new list the next time they look.

## What it doesn't do

It changes nothing in the database, takes no SQL, gives no second page of a long list, and doesn't connect the Plik server to the database directly. For what has to change something in another system, see [Approve a change](postgres-connectors.md#approve-a-change).

## Verification

```bash
npx vitest run test/reports-catalog.test.ts test/reports-door.test.ts
POSTGRES_PROOF=1 npx vitest run test/postgres-reports-service.test.ts test/postgres-reports-answers.test.ts
```

The first two need no database. The third reads a made-up shop's database on a real PostgreSQL. The last asks in a conversation of a chat server connected to the program, with a script in place of the AI.
