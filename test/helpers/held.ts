// What this process still holds once all that isn't held was let go of. One
// collection may leave some of it for the next, so it goes on while it helps.
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";

const MOST_ROUNDS = 10;

export const held = (): number => {
  setFlagsFromString("--expose-gc");
  const collect: unknown = runInNewContext("gc");
  if (typeof collect !== "function") {
    throw new TypeError("No way to collect");
  }
  const collected = (): number => {
    Reflect.apply(collect, undefined, []);
    const { external, heapUsed } = process.memoryUsage();
    return heapUsed + external;
  };
  let least = collected();
  for (let round = 1; round < MOST_ROUNDS; round += 1) {
    const now = collected();
    if (now >= least) {
      break;
    }
    least = now;
  }
  return least;
};
