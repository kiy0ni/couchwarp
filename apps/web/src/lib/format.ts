/** A duration in ms for people: rounded, with a no-break space before the unit. */
export function ms(value: number | null): string {
  return value === null ? '…' : `${Math.round(value)} ms`
}
