// Only an explicit output contract followed by a question and a list. The
// caller checks the conversation and available sources separately.
const LABEL =
  /^(?:responda|retorne|indique|devolva|informe|escreva|answer|reply|return|give|output)\s+(?:apenas|somente|exclusivamente|s[oó]|only|just)(?:\s+(?:com|with))?(?:\s+(?:a|o|the|one|um|uma|single|option|correct))*\s+(?:letra|n[uú]mero|c[oó]digo|r[oó]tulo|letter|number|label|code)(?:\s+(?:da|do|de|alternativa|op[cç][aã]o|resposta|corret[ao]|v[aá]lid[ao]|escolhida|of|the|correct|option|answer))*[.:!]?$/iu;
const SINGLE =
  /^(?:pick|choose|select|return|give) (?:a single|one) (?:label|letter|code|number)(?: only| and (?:return |give )?nothing else)[.!:]?$/iu;
const CONTEXT =
  /(?<![\p{L}\p{N}_])(?:wiki|hist[oó]rico|history|previous|earlier|anterior|fontes?|sources?|cite|citar|anexos?|attachments?|files?|arquivos?|documentos?|documents?|notes?|notas?|mem[oó]ria|memory|conversa|chat|web|https?|search|lookup|pesquise|consulte|salve|crie|create|save|send|envie|remember|lembre|agende|schedule|tarefa|task|channel|canal|rotina|routine|pdf|planilha|spreadsheet|csv|hoje|amanh[aã]|ontem|agora|atual|today|tomorrow|yesterday|current|now|reminder|lembrete|ask|pergunte|horas?|time|clock|date|data|ano|year|month|mês|day|dia|anote)(?![\p{L}\p{N}_])/iu;
const OPTION = /^\(?(?<label>[a-z]|\d{1,2})[).:]\s+\S/iu;

export function labelSelection(text: string): boolean {
  const lines = text.trim().split(/\s*\n\s*/u);
  const header = lines.shift();
  if (
    header === undefined ||
    (!LABEL.test(header) && !SINGLE.test(header)) ||
    CONTEXT.test(text)
  ) {
    return false;
  }
  if (lines[0] === "```" && lines.at(-1) === "```") {
    lines.pop();
    lines.shift();
  }
  const question = lines.shift() ?? "";
  if (!/^[^?!;.]+\?$/u.test(question) || lines.length < 2) {
    return false;
  }
  const labels = lines.map((line) =>
    OPTION.exec(line)?.groups?.label?.toLowerCase()
  );
  return !labels.includes(undefined) && new Set(labels).size === labels.length;
}
