// What a command said, kept within a limit while it runs: its start and,
// mostly, its end, since errors usually come last.
import { StringDecoder } from "node:string_decoder";

export class Output {
  private readonly head: number;
  private readonly most: number;
  private readonly decoder = new StringDecoder("utf-8");
  private start = "";
  private end = "";
  private left = 0;

  constructor(most: number) {
    this.most = most;
    this.head = Math.floor(most * 0.2);
  }

  add(chunk: Buffer): void {
    this.take(this.decoder.write(chunk));
  }

  get cut(): boolean {
    return this.left > 0;
  }

  text(): string {
    this.take(this.decoder.end());
    if (!this.cut) {
      return this.start + this.end;
    }
    // Half of a character on either side goes with what was left out. Only
    // here: until something is, the start and the end are joined again.
    const start = this.start.replace(/[\uD800-\uDBFF]$/u, "");
    const end = this.end.replace(/^[\uDC00-\uDFFF]/u, "");
    const halves =
      this.start.length - start.length + (this.end.length - end.length);
    return `${start}\n[${this.left + halves} characters left out]\n${end}`;
  }

  private take(text: string): void {
    const room = this.head - this.start.length;
    this.start += text.slice(0, Math.max(room, 0));
    this.end += text.slice(Math.max(room, 0));
    const over = this.end.length - (this.most - this.head);
    if (over > 0) {
      this.left += over;
      this.end = this.end.slice(over);
    }
  }
}
