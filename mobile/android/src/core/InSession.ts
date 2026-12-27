/**
 * Asks the server something for who is signed in now. `visit` goes up when this phone is signed out. False when that
 * happened meanwhile: there is nothing to say then, not even what the server refused.
 */
export const inSession = async (
  visit: () => number,
  ask: () => Promise<unknown>
): Promise<boolean> => {
  const mine = visit();
  try {
    await ask();
  } catch (error) {
    if (mine !== visit()) {
      return false;
    }
    throw error;
  }
  return mine === visit();
};

/**
 * Requests of one session, each after the one before, for the server to get them in the order they were made. One that
 * failed doesn't hold the next. One that ended after this phone was signed out is the last: those behind it don't go.
 */
export class InOrder {
  private last: Promise<boolean> = Promise.resolve(true);

  run(ask: () => Promise<boolean>): Promise<boolean> {
    const call = this.after(this.last, ask);
    this.last = call.catch(() => true);
    return call;
  }

  private async after(
    before: Promise<boolean>,
    ask: () => Promise<boolean>
  ): Promise<boolean> {
    return (await before) && (await ask());
  }
}
