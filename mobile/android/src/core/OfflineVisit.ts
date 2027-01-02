// A screen can open the last copy before the server confirms access. Until
// then a delayed sign-out for that copy must still reach its pending readers.
interface Copy {
  confirmed: number;
  pending: Set<OfflineVisit>;
  revoked: number;
}

export class OfflineVisit {
  private static readonly copies = new Map<string, Copy>();
  private static next = 0;
  private readonly order = ++OfflineVisit.next;
  private readonly copy: Copy;
  private generation: number;
  private readonly server: string;
  private readonly discard: () => void;

  constructor(server: string, discard: () => void) {
    this.server = server;
    this.discard = discard;
    this.copy = OfflineVisit.copies.get(server) ?? {
      confirmed: 0,
      pending: new Set<OfflineVisit>(),
      revoked: 0,
    };
    this.generation = this.copy.revoked;
    OfflineVisit.copies.set(server, this.copy);
  }

  static forget(server: string): void {
    OfflineVisit.copies.delete(server);
  }

  private get superseded(): boolean {
    return (
      OfflineVisit.copies.get(this.server) !== this.copy ||
      this.order < this.copy.confirmed
    );
  }

  get revoked(): boolean {
    return this.superseded || this.copy.revoked !== this.generation;
  }

  watch(): void {
    if (this.revoked) {
      this.discard();
    } else {
      this.copy.pending.add(this);
    }
  }

  stop(): void {
    this.copy.pending.delete(this);
  }

  confirm(): boolean {
    if (this.superseded) {
      return false;
    }
    this.stop();
    this.copy.confirmed = this.order;
    this.generation = this.copy.revoked;
    return true;
  }

  signOut(erase: () => void): void {
    if (this.revoked) {
      return;
    }
    this.stop();
    this.copy.revoked += 1;
    const readers = [...this.copy.pending];
    this.copy.pending.clear();
    try {
      erase();
    } finally {
      // Reading positions must see the erasure before dropping their copy.
      for (const reader of readers) {
        reader.discard();
      }
    }
  }
}
