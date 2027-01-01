// What went wrong, by a kind of our own. `code`: PostgreSQL's five characters
// for it, which hold nothing of the data.
export type ReadProblem = "account" | "busy" | "too_slow" | "unavailable";
export class ReadError extends Error {
  override name = "ReadError";
  readonly code: string | undefined;
  readonly problem: ReadProblem;
  constructor(problem: ReadProblem, code?: string) {
    super(problem);
    this.code = code;
    this.problem = problem;
  }
}
