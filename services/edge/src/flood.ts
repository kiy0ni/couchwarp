/**
 * Messages per sender in a fixed window, kept in memory by a room. A room that hibernates
 * forgets the counts, which only ever lets a sender start again from zero.
 */
export class FloodGate {
  private readonly windows = new Map<string, { start: number; count: number }>()

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
  ) {}

  /** Counts one message from `sender`; false once the sender went over the limit. */
  admit(sender: string, now: number): boolean {
    const window = this.windows.get(sender)
    if (!window || now - window.start >= this.windowMs) {
      this.windows.set(sender, { start: now, count: 1 })
      return true
    }
    window.count += 1
    return window.count <= this.limit
  }

  forget(sender: string): void {
    this.windows.delete(sender)
  }
}
