// The server's clock set back an hour for as long as `work`, as whoever keeps
// the machine or its time service may do.
import { vi } from "vitest";

const HOUR = 3_600_000;

export async function clockBack<T>(work: () => Promise<T>): Promise<T> {
  const real = Date.now;
  const clock = vi.spyOn(Date, "now").mockImplementation(() => real() - HOUR);
  try {
    return await work();
  } finally {
    clock.mockRestore();
  }
}
