/**
 * units.ts — every length this console shows or takes is in centimetres;
 * the robot's wire protocol is in millimetres. These are the conversions.
 */

function roundTo(value: number, places: number): number {
  const factor = 10 ** places;
  return Math.round(value * factor) / factor;
}

/** Rounded to 3 decimals so float noise (`12.85 * 10` is
 * `128.49999999999997`) never reaches the wire or the log. */
export function cmToMm(cm: number): number {
  return roundTo(cm * 10, 3);
}

/** Rounded to 4 decimals, one more than {@link cmToMm}, so a value
 * survives the trip there and back. */
export function mmToCm(mm: number): number {
  return roundTo(mm / 10, 4);
}
