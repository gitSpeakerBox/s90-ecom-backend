/**
 * Money helpers. Amounts are QAR stored as numbers with at most two decimals
 * (halalas). Always round results of arithmetic with `roundMoney` before
 * storing or comparing.
 */

export function roundMoney(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100
}

/** True for a finite, non-negative amount with no more than two decimals. */
export function isMoney(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && roundMoney(value) === value
}

/** True when two amounts are equal after rounding to two decimals. */
export function moneyEquals(a: number, b: number): boolean {
  return roundMoney(a) === roundMoney(b)
}
