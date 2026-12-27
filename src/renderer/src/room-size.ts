// How much room files take, as a person reads it.
import { locale } from "../../shared/lang";

const UNITS = ["B", "KB", "MB", "GB"] as const;

export const roomSize = (bytes: number): string => {
  let [amount, unit] = [bytes, 0];
  while (amount >= 1024 && unit < UNITS.length - 1) {
    amount /= 1024;
    unit += 1;
  }
  // A tenth of a megabyte tells two files apart. A tenth of a kilobyte tells nothing.
  const shown = amount.toLocaleString(locale(), {
    maximumFractionDigits: unit > 1 ? 1 : 0,
  });
  return `${shown} ${UNITS[unit]}`;
};
