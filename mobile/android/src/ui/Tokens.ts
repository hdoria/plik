import { L10n, t } from './L10n';

/** DecimalFormat("0.#"): one decimal at most (half-even, as Java rounds), in the phone's locale. */
function oneDecimal(v: number): string {
  const scaled = v * 10;
  const f = Math.floor(scaled);
  const diff = scaled - f;
  const r = diff > 0.5 ? f + 1 : diff < 0.5 ? f : f % 2 === 0 ? f : f + 1;
  try {
    return new Intl.NumberFormat(L10n.locale, { maximumFractionDigits: 1, useGrouping: false }).format(r / 10);
  } catch {
    return String(r / 10);
  }
}

/** 190k, 20,2 mi, 20 bi: the way the desktop says it (20.2M in English). (UsageBar.tokens) */
export function usageTokens(n: number): string {
  if (n >= 1_000_000_000) return t('%@ bi', oneDecimal(n / 1_000_000_000));
  if (n >= 1_000_000) return t('%@ mi', oneDecimal(n / 1_000_000));
  if (n >= 1000) return `${Math.trunc(n / 1000)}k`;
  return `${Math.trunc(n)}`;
}
