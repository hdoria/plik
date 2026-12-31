// Imported only by the disposable server. Count dispatches across process
// restarts, without retaining a request. The first answer is immediate.
import { setTimeout as wait } from "node:timers/promises";

let count = 0;
globalThis.fetch = async (input, init) => {
  const address = input instanceof Request ? input.url : String(input);
  if (
    address !== "https://api.openai.com/v1/responses" ||
    new Headers(init?.headers).get("authorization") !==
      "Bearer fixture-only-not-a-key"
  ) {
    throw new Error("No external requests in this test");
  }
  count += 1;
  process.stdout.write("[test] work provider called\n");
  const poster =
    typeof init?.body === "string" && init.body.includes("Cartaz do");
  if (count > 1 || poster) {
    await wait(45_000, undefined, { signal: init?.signal ?? undefined });
  }
  return Response.json({
    status: "completed",
    output: [
      {
        type: "message",
        role: "assistant",
        content: [{ type: "output_text", text: "Bom dia!" }],
      },
    ],
  });
};
