// The few messages of PostgreSQL's protocol (version 3) that the embedded database writes itself: a letter, the length
// with itself included, the body. All the others go between `pg` and PGlite as they come.
const LETTER = 1;
const LENGTH = 4;

const text = (value: string): Buffer => Buffer.from(`${value}\0`);
const int = (value: number): Buffer => {
  const bytes = Buffer.alloc(LENGTH);
  bytes.writeInt32BE(value);
  return bytes;
};
const message = (letter: string, ...parts: Buffer[]): Buffer => {
  const body = Buffer.concat(parts);
  return Buffer.concat([Buffer.from(letter), int(body.length + LENGTH), body]);
};

// Outside a transaction, in one, or in one that failed and takes nothing but its end.
export type Status = "I" | "T" | "E";

export const ready = (status: Status): Buffer =>
  message("Z", Buffer.from(status));

// Signed in, and a number for the connection.
export const welcome = (id: number): Buffer =>
  Buffer.concat([
    message("R", int(0)),
    message("K", int(id), int(0)),
    ready("I"),
  ]);

export const refusal = (code: string, said: string): Buffer =>
  message(
    "E",
    text("SERROR"),
    text("VERROR"),
    text(`C${code}`),
    text(`M${said}`),
    Buffer.alloc(LETTER)
  );

export const done = (command: string): Buffer => message("C", text(command));

// Whether a batch is the end of a transaction, as `pg` writes one without values.
export const endsIt = (batch: Buffer): boolean =>
  /^Q.{4}\s*(?:ABORT|COMMIT|END|ROLLBACK)\b(?!\s+TO\b)/isu.test(
    batch.toString("latin1", 0, 64)
  );

// The status an answer ends with. It is always the last message of a whole one, so one without it was cut short.
export const statusOf = (answer: Buffer): Status | undefined =>
  (["I", "T", "E"] as const).find((status) => {
    const end = ready(status);
    return answer.subarray(-end.length).equals(end);
  });

// An error `pg` would tell by its code.
export const coded = (code: string, said: string, cause?: unknown): Error =>
  Object.assign(new Error(said, { cause }), { code });

// What `pg` wrote, a message at a time. The first of a connection has no letter.
export class Messages {
  private started = false;
  private waiting = Buffer.alloc(0);

  take(chunk: Buffer): { letter: string; bytes: Buffer }[] {
    this.waiting = Buffer.concat([this.waiting, chunk]);
    const whole: { letter: string; bytes: Buffer }[] = [];
    for (;;) {
      const head = this.started ? LETTER : 0;
      if (this.waiting.length < head + LENGTH) {
        return whole;
      }
      const end = head + this.waiting.readInt32BE(head);
      if (this.waiting.length < end) {
        return whole;
      }
      whole.push({
        bytes: this.waiting.subarray(0, end),
        letter: this.waiting.toString("latin1", 0, head),
      });
      this.waiting = this.waiting.subarray(end);
      this.started = true;
    }
  }
}
