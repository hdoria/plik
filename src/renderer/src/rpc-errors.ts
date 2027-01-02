// How a call fails (rpc.ts), when a page has to tell. Any other failure is a plain Error with the words to show.

// This call cannot make a change. An earlier call may still have reached the server.
export class RpcRejection extends Error {
  override name = 'RpcRejection'
}

// The renderer or bridge stopped this request before the method could run.
export class NotSent extends RpcRejection {
  override name = 'NotSent'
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
