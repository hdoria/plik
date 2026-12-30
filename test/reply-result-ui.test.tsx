import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it } from "vitest";

import { ReplyResultCard } from "../src/renderer/src/components/ReplyResultCard";
import { setLang } from "../src/shared/lang";
import type { ReplyResult } from "../src/shared/reply-result";
import type { Artifact } from "../src/shared/types";

const image = (id: string): Artifact => ({
  id,
  agentId: "lia",
  conversationId: "dm",
  messageId: "m",
  kind: "image",
  name: id,
  title: id,
  source: "",
  size: 1,
  createdAt: 1,
});

const render = (result: ReplyResult, files: Artifact[] = []) =>
  renderToStaticMarkup(
    createElement(ReplyResultCard, { result, files, picture: (id) => id })
  );

describe("a delivered PostgreSQL result in chat", () => {
  beforeEach(() => {
    setLang("pt");
  });

  it("shows the pictures in order and cannot confirm a missing picture", () => {
    const result = {
      status: "checked",
      image: "new.png",
      imageBefore: "old.png",
    } as const;
    const html = render(result, [
      image("new.png"),
      image("other.png"),
      image("old.png"),
    ]);
    expect(html).toContain("Conferido");
    expect(html).toMatch(/Antes.*old\.png.*Depois.*new\.png/u);
    expect(html).not.toContain("other.png");
    expect(render(result)).toContain("Não conferido");
  });

  it("keeps the next step as text and leaves unsafe links out", () => {
    const html = render({
      status: "stopped",
      needs: "Visit <private>",
      link: "file:///private",
    });
    expect(html).toContain("Parou no meio");
    expect(html).toContain("Próximo passo");
    expect(html).toContain("Visit &lt;private&gt;");
    expect(html).not.toContain("href");
  });

  it("distinguishes an unsuccessful check from an explicit gap", () => {
    const html = render({ status: "unchecked", run: 2, passed: false });
    expect(html).toContain("Não conferido");
    expect(html).toContain("A execução 2 falhou");
    expect(render({ status: "unchecked", unchecked: "No network" })).toContain(
      "No network"
    );
  });
});
