import { expect, test } from "vitest";

import { labelSelection } from "../src/core/ai/label-selection";

test.each([
  "Choose a single number only.\nHow many sides in a triangle?\n2: two\n3: three",
  "Indique só o código da opção válida.\nQual é maior?\nX) 3\nY) 5",
  "Reply only with the letter.\nWhich is larger?\n(M) 9\n(N) 1",
  "Indique só o número:\r\nQual é par?\r\n1. 2\r\n2. 3",
  "Return just the label\n```\nWhich is a fruit?\nx: pear\ny: rice\n```",
  "Escreva exclusivamente o código.\nQual é um metal?\nP) ouro\nQ) gelo",
])("recognizes a single label request in %s", (text) => {
  expect(labelSelection(text)).toBeTruthy();
});

test.each([
  "Answer only with the letter and explain.\nWhich?\nA) red\nB) blue",
  "Reply only with a number.\nWhat was the previous total?\n1) 9\n2) 10",
  "Return only the label.\nWhich?\nA) red\na) blue",
  "Return only the label.\nWhich?\nA) red",
  "Return only the label.\nWhich?\nA) red\nB) blue\nThen make a task.",
  "Which?\nA) red\nB) blue",
  "Responda só a letra.\nQual opção você pode agendar?\nA) reunião\nB) visita",
  "Reply only with a letter.\nWhich? Ask me first.\nA) Up\nB) Down",
  "Indique só a letra.\nQue dia é hoje?\nX) Quarta\nY) Quinta",
  "Indique só a letra.\nQue dia é amanhã?\nX) Quarta\nY) Quinta",
  "Indique só a letra.\nQue horas são?\nX) 8h\nY) 9h",
  "Retorne somente o código.\nAnote a resposta. Qual é maior?\nA) 3\nB) 1",
  "Responda somente a letra.\nFaça um lembrete.\nX) 8h\nY) 9h",
])("keeps tools for an ambiguous or contextual request in %s", (text) => {
  expect(labelSelection(text)).toBeFalsy();
});
