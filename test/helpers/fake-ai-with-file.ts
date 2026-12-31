// Loaded with `node --import` into a server a test starts
// (test/postgres-web-made-files-ui.test.ts), never into a real one. The server
// goes out to OpenAI through fetch, and here fetch answers in its place as a
// model that makes the file it is asked for, so nothing leaves the machine. It
// takes only the fixture key and refuses any address that isn't this machine's.
import { createHash } from "node:crypto";

export const KEY = "Bearer fixture-only-not-a-key";
const local = /^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?\//u;
const original = globalThis.fetch;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null;

const say = (text: string): Response =>
  Response.json({
    output: [
      {
        content: [{ text, type: "output_text" }],
        role: "assistant",
        type: "message",
      },
    ],
    status: "completed",
  });

const PLAN = `# Plano de exemplo

O **pomar** abre em março, com três canteiros e uma horta.

- Comprar as mudas
- Preparar a terra

| Etapa | Mês |
| --- | --- |
| Plantio | março |
| Colheita | julho |
`;
const TABLE = "Etapa,Mudas\nPlantio,120\nColheita,96\n";

const make = (name: string, format: string): Response =>
  Response.json({
    output: [
      {
        arguments: JSON.stringify({
          format,
          message: "Pronto. Reuni o que combinamos aqui.",
          name,
        }),
        call_id: `call_${format}`,
        name: "make_file",
        type: "function_call",
      },
    ],
    status: "completed",
  });

// A script that leaves three files on its computer, to go with the answer.
const runs = (): Response =>
  Response.json({
    output: [
      {
        arguments: JSON.stringify({
          attach: [
            "Vendas por cidade.png",
            "Vendas por cidade.csv",
            "somar.py.txt",
          ],
          script: "python3 somar.py",
        }),
        call_id: "call_run",
        name: "run_code",
        type: "function_call",
      },
    ],
    status: "completed",
  });

// What it was asked for, and in the next round what goes in it.
const answer = (asked: string, writing: boolean): Response => {
  if (asked.includes("Some as vendas")) {
    return writing ? say("Somei. O gráfico e a tabela estão aqui.") : runs();
  }
  const sheet = asked.includes("planilha");
  if (writing) {
    return say(sheet ? TABLE : PLAN);
  }
  if (sheet) {
    return make("Mudas por etapa", "xlsx");
  }
  return make("Plano de exemplo", asked.includes("PDF") ? "pdf" : "docx");
};

const changeAnswer = (prompt: unknown): Response | undefined => {
  const asked = String(prompt);
  if (Array.isArray(prompt)) {
    const parts = prompt.filter(isRecord);
    const text = String(parts[0]?.text);
    if (
      text.includes("1. (45%, 50%) Use verde na barra de Natal") &&
      text.includes("2. (") &&
      text.includes("Aumente o título")
    ) {
      const hashes = parts
        .filter((p) => p.type === "input_image")
        .map((p) =>
          createHash("sha256")
            .update(
              Buffer.from(String(p.image_url).split(",")[1] ?? "", "base64")
            )
            .digest("hex")
            .slice(0, 16)
        );
      return say(`Imagens conferidas ${hashes.join(" ")}`);
    }
  }
  if (
    asked.includes("somar.py.txt") &&
    asked.includes("linha 1") &&
    asked.includes("linha 2") &&
    asked.includes("Renomeie a função") &&
    asked.includes("Some as taxas") &&
    asked.includes("def somar(valores)") &&
    asked.includes("return sum(valores)")
  ) {
    return say("Código e linhas conferidos");
  }
  return undefined;
};

function delivered(asked: string, output: unknown) {
  if (asked.includes("Some as vendas") && typeof output === "string") {
    const result: unknown = JSON.parse(output);
    if (
      isRecord(result) &&
      Array.isArray(result.images) &&
      isRecord(result.images[0])
    ) {
      return Response.json({
        status: "completed",
        output: [
          {
            type: "function_call",
            call_id: "deliver",
            name: "deliver_result",
            arguments: JSON.stringify({
              title: "O gráfico e a tabela estão aqui.",
              state: "done",
              needs: "Confira os totais antes de enviar.",
              link: "https://example.org/vendas",
              proof: { ran: result.check, image: result.images[0].id },
            }),
          },
        ],
      });
    }
  }
  return null;
}

globalThis.fetch = async (input, init = {}) => {
  const address = input instanceof Request ? input.url : String(input);
  if (local.test(address)) {
    return await original(input, init);
  }
  const body: unknown =
    typeof init.body === "string" ? JSON.parse(init.body) : undefined;
  if (
    address !== "https://api.openai.com/v1/responses" ||
    new Headers(init.headers).get("authorization") !== KEY ||
    !isRecord(body) ||
    !Array.isArray(body.input)
  ) {
    throw new Error("This test server reaches no one outside this machine");
  }
  const turns = body.input.filter(isRecord);
  const prompt = turns.findLast((t) => t.role === "user")?.content;
  const checked = changeAnswer(prompt);
  if (checked) {
    return checked;
  }
  const asked = String(prompt);
  if (asked.includes("Confira o pacote")) {
    return say(
      asked.includes("notes.txt (6 B)") &&
        asked.includes("cherry") &&
        !asked.includes("withheld") &&
        !asked.includes("private-title")
        ? "Li as notas do pacote."
        : "Não recebi as notas."
    );
  }
  const result = delivered(asked, turns.at(-1)?.output);
  if (result) {
    return result;
  }
  const writing = turns.at(-1)?.type === "function_call_output";
  return writing || Array.isArray(body.tools)
    ? answer(asked, writing)
    : say("Resumo de exemplo");
};
process.stdout.write("[test] simulated AI: nothing leaves this machine\n");
