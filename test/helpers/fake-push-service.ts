// Loaded with `node --import` after fake-openai.mjs into a server a test starts
// (test/postgres-push-server.test.ts), never into a real one: what the server
// hands to Chrome's push service goes to the test's file (PUSHES_FILE), a line
// each, and every other request to the one before it. Nothing leaves the
// machine.
import { appendFileSync } from "node:fs";

const others = globalThis.fetch;

globalThis.fetch = async (input, init) => {
  const endpoint = input instanceof Request ? input.url : String(input);
  if (!endpoint.startsWith("https://fcm.googleapis.com/")) {
    return await others(input, init);
  }
  const message = await new Response(init?.body).arrayBuffer();
  const body = Buffer.from(message).toString("base64");
  const file = process.env.PUSHES_FILE ?? "";
  appendFileSync(file, `${JSON.stringify({ body, endpoint })}\n`);
  return new Response(null, { status: 201 });
};
