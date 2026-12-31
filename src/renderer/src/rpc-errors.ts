// How a call fails (rpc.ts), when a page has to tell. Any other failure is a plain Error with the words to show.

// The server answered, and the answer was no: nothing is left running that may still change something.
export class RpcRejection extends Error {
  override name = 'RpcRejection'
}

// The server never answered: if it was a change, it may have been made or not.
export class NoAnswer extends Error {
  override name = 'NoAnswer'
}

// The server answered that it couldn't: nobody said no, so asking again may work (FAILED in src/shared/rpc.ts).
export class FailedError extends RpcRejection {
  override name = 'FailedError'
}

// The server refused, and says which refusal it is (RefusalCode in src/shared/administration.ts) beside its words.
export class Refused extends RpcRejection {
  override name = 'Refused'
  constructor(message: string, readonly code: string) {
    super(message)
  }
}
