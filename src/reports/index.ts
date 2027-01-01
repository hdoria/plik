// Separate entry point and process (docs/report-database.md): the reports of
// somebody's PostgreSQL, over MCP, for the agents allowed to read them. Mount
// only its own folder. It has nothing of an installation's.
import { forgetOthers, StartError, startReports } from "./start";

forgetOthers(process.env);

async function main(): Promise<void> {
  try {
    const running = await startReports(process.env, (line) => {
      process.stdout.write(`${JSON.stringify(line)}\n`);
    });
    const stop = (): void => {
      void running.close();
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  } catch (error) {
    const why =
      error instanceof StartError
        ? error.message
        : "It failed in a way it has no words for";
    process.stderr.write(`Cannot start the report service. ${why}.\n`);
    process.exitCode = 1;
  }
}

void main();
