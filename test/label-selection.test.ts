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

const longRequest = [
  "Devolva apenas o identificador da opção escolhida.",
  "Um estacionamento opera em dois turnos.",
  "Cada setor dispõe de vagas cobertas e descobertas. ".repeat(25),
  "O primeiro setor contém 18 vagas cobertas e o segundo, 27.",
  "Qual é o total de vagas cobertas?",
  "(Q) 35",
  "(S) 45",
].join("\n");

test.each([
  [longRequest, "(S) 45", "S"],
  [longRequest, "(Q)", "Q"],
  [
    "Return just the label.\nWhich is a mammal?\n2. lizard\n7. bat",
    "7. bat",
    "7",
  ],
  [
    "Reply only with the code.\nWhich is red?\nx: apple\ny: coal",
    "x: apple",
    "x",
  ],
  [
    "Responda só com o número da opção.\nQual é ímpar?\n1) 22\n2) 21",
    "2) 21",
    "2",
  ],
])(
  "returns only the identifier for an exact option echo %s",
  (prompt, answer, expected) => {
    const selection = labelSelection(prompt);
    expect(selection && selection.format(answer)).toBe(expected);
  }
);

test.each([
  "?",
  "45",
  "(S) 35",
  "S or Q",
  "I cannot answer.",
  "(Q) 35 and (S) 45",
  "(S) 45, maybe",
  "Q) 35",
  "No",
  "X",
])("keeps a non-matching or ambiguous response intact: %s", (answer) => {
  const selection = labelSelection(longRequest);
  expect(selection && selection.format(answer)).toBe(answer);
});

test.each([
  "Retorne só a letra.\nUse o histórico.\nQual é maior?\nA) 1\nB) 2",
  "Answer only with the letter.\nWhich?\nA) Red\nB) Blue\nExplain your reasoning.",
  "Reply only with the number.\nWhich?\n1. red\n1. blue",
  "Devolva só o código.\nO time votou.\nQual venceu?\nA) sim\nB) não\nCrie um aviso.",
  "Indique só a letra.\nMarque na agenda.\nQual opção é a maior?\nA) 13\nB) 21",
  "Answer just the label.\nTurn this into a calendar entry.\nWhich is later?\nZ: 8 am\nM: 9 pm",
  "Indique só a letra.\nConfira no calendário.\nQual opção?\nA) sim\nB) não",
  "Responda só a letra.\nEm vez da letra, escreva o valor por extenso.\nQual é par?\nA) 4\nB) 3",
  "Return only the number.\nWhich is larger?\nA) 10\nB) 42",
  "Indique só a letra.\nQual é maior?\n1. 10\n2. 42",
  "Choose a single letter only.\nWhich one?\nWhich two?\nA) 1\nB) 2",
])("does not shorten an answer for %s", (prompt) => {
  expect(labelSelection(prompt)).toBeFalsy();
});

test.each([
  ["Return only the number.\nWhich is odd?\n1. 24\n2. 15", "2. 15"],
  ["Return only the number.\nHow many pairs?\n1) four\n2) eight", "1) four"],
  ["Answer only with the letter.\nWhich comes after E?\nA) F\nB) G", "A) F"],
])(
  "keeps an echo when the requested type can mean the value in %s",
  (prompt, answer) => {
    const selection = labelSelection(prompt);
    expect(selection?.format(answer) ?? answer).toBe(answer);
  }
);

test.each([
  "1. Keep the full response.\nA) red\nB) blue",
  "I. Use the exact wording.\nA) red\nB) blue",
  "Z) Provide a short explanation.\nA) red\nB) blue",
  "A) Return the name in full.\nB) red\nC) blue",
  "A) Responda com o texto completo.\nB) azul\nC) verde",
  "A) red\nB: blue",
])("keeps tools when a directive could be an option in %s", (lines) => {
  expect(
    labelSelection(`Return just the label.\nWhich is a color?\n${lines}`)
  ).toBeUndefined();
});
