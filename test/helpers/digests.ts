// The page's digests (src/renderer/src/digest.ts) still on their way. A request
// that waits for one leaves only after it, however long the computer takes: a
// screen's test waits for them instead of for a fixed moment.
type Digest = typeof import("../../src/renderer/src/digest");

const underWay = new Set<Promise<string>>();

// For `vi.mock`: the page's own digest, followed until it ends.
export const followed = ({ digestOf }: Digest): Digest => ({
  digestOf: async (text) => {
    const digest = digestOf(text);
    underWay.add(digest);
    try {
      return await digest;
    } finally {
      underWay.delete(digest);
    }
  },
});

const turn = async (): Promise<void> => {
  await new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
};

// What was started by now has asked for what it asks for, or has nothing to ask.
export const digestsDone = async (): Promise<void> => {
  await turn();
  while (underWay.size > 0) {
    // oxlint-disable-next-line no-await-in-loop -- one that ends may start another
    await Promise.allSettled(underWay);
    // oxlint-disable-next-line no-await-in-loop -- what waited for it goes on
    await turn();
  }
};
