/** Identify the current intent independently of how the work is performed. */
export class LatestOperation {
  #generation = 0

  /** @returns A check that remains true until the next operation or invalidation. */
  start(): () => boolean {
    const generation = ++this.#generation
    return () => generation === this.#generation
  }

  /** Invalidate the outstanding operation without starting another one. */
  invalidate(): void { this.#generation++ }
}
