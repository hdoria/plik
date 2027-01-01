const LABEL =
  /^(?:responda|retorne|indique|devolva|informe|escreva|answer|reply|return|give|output)\s+(?:apenas|somente|exclusivamente|s[oó]|only|just)(?:\s+(?:com|with))?(?:\s+(?:a|o|the|one|um|uma|single|option|correct))*\s+(?:letra|n[uú]mero|c[oó]digo|r[oó]tulo|identificador|letter|number|label|identifier|code)(?:\s+(?:da|do|de|alternativa|op[cç][aã]o|resposta|corret[ao]|v[aá]lid[ao]|escolhida|of|the|correct|option|answer))*[.:!]?$/iu;
const SINGLE =
  /^(?:pick|choose|select|return|give) (?:a single|one) (?:label|letter|code|number)(?: only| and (?:return |give )?nothing else)[.!:]?$/iu;
const CONTEXT =
  /(?<![\p{L}\p{N}_])(?:wiki|hist[oó]rico|history|previous|earlier|anterior|fontes?|sources?|cite|citar|anexos?|attachments?|files?|arquivos?|documentos?|documents?|notes?|notas?|mem[oó]ria|memory|conversa|chat|web|https?|search|lookup|pesquise|consulte|salv(?:e|ar)|cri(?:e|ar)|create|save|send|envi(?:e|ar)|remember|lembr(?:e|ar)|agend(?:e|ar)|schedule|tarefa|task|channel|canal|rotina|routine|pdf|planilha|spreadsheet|csv|hoje|amanh[aã]|ontem|agora|atual|today|tomorrow|yesterday|current|now|reminder|lembrete|ask|pergunte|horas?|time|clock|date|data|ano|year|month|mês|day|dia|anot(?:e|ar)|pesquisar|consultar|perguntar|faça|fazer|mandar|mande|guard(?:e|ar)|program(?:e|ar)|pode|poderia|could|please|agenda|marque|calendar|turn this into|book|record|register|registre|publique|post|publish|email|mail|delete|remova|apague|explique|explain|calend[aá]rio|confira|em vez|instead|ignore|desconsidere|por extenso|also|tamb[eé]m)(?![\p{L}\p{N}_])/iu;
const DIRECTIVE =
  /^(?:responda|retorne|indique|devolva|informe|escreva|inclua|forneça|use|answer|reply|return|give|output|include|provide|keep|write|respond)\b/iu;
const OPTION =
  /^(?<marker>\((?<wrapped>[a-z]|\d{1,2})\)|(?<bare>[a-z]|\d{1,2})[).:])\s+\S/iu;

export interface LabelSelection {
  format: (answer: string) => string;
}

function matchesKind(header: string, label: string): boolean {
  if (/number|n[uú]mero/iu.test(header)) {
    return /^\d+$/u.test(label);
  }
  return !/letter|letra/iu.test(header) || /^[a-z]$/iu.test(label);
}

function ambiguousValue(header: string, options: string[]): boolean {
  if (/option|op[cç][aã]o|alternativa/iu.test(header)) {
    return false;
  }
  return (
    /number|n[uú]mero/iu.test(header) ||
    (/letter|letra/iu.test(header) &&
      options.some((line) => /^\S+\s+\p{L}$/u.test(line)))
  );
}

function selectionOf(
  header: string,
  options: string[]
): LabelSelection | undefined {
  const echoes = new Map<string, string>();
  let style: string | undefined;
  let previous = -1;
  for (const line of options) {
    const groups = OPTION.exec(line)?.groups;
    const label = groups?.wrapped ?? groups?.bare;
    if (
      groups?.marker === undefined ||
      label === undefined ||
      !matchesKind(header, label) ||
      DIRECTIVE.test(line.slice(groups.marker.length).trimStart())
    ) {
      return undefined;
    }
    const numeric = /^\d+$/u.test(label);
    const marker = groups.marker.replace(label, numeric ? "0" : "a");
    const position = numeric
      ? Number(label)
      : (label.toLowerCase().codePointAt(0) ?? -1);
    if ((style !== undefined && style !== marker) || position <= previous) {
      return undefined;
    }
    style = marker;
    previous = position;
    echoes.set(line, label);
    echoes.set(groups.marker, label);
  }
  if (ambiguousValue(header, options)) {
    return { format: (answer) => answer };
  }
  return { format: (answer) => echoes.get(answer.trim()) ?? answer };
}

// Preserve the user's exact spelling. The option text alone, a leading
// letter or even a plausible explanation never establishes the selection.
export function labelSelection(text: string): LabelSelection | undefined {
  const lines = text
    .trim()
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(Boolean);
  const header = lines.shift() ?? "";
  if ((!LABEL.test(header) && !SINGLE.test(header)) || CONTEXT.test(text)) {
    return undefined;
  }
  const fenced = lines[0] === "```" && lines.at(-1) === "```";
  if (fenced) {
    lines.pop();
    lines.shift();
  }
  const start = lines.findIndex((line) => OPTION.test(line));
  if (start < 1 || lines.length - start < 2) {
    return undefined;
  }
  const question = lines.slice(0, start).join("\n");
  if (
    !/^[^?!;]+\?$/u.test(question) &&
    !(fenced && /^[^?!;]+[.:]$/u.test(question))
  ) {
    return undefined;
  }
  return selectionOf(header, lines.slice(start));
}
