/**
 * Validate a collector or discovery option before making a request.
 * @param value Configured number after applying the source default.
 * @param name Option name for the error message.
 * @param min Inclusive lower limit in the option's units.
 * @param max Inclusive upper limit in the same units.
 * @returns The unchanged integer.
 * @throws TypeError for a non-integer or an out-of-range value.
 */
export function boundedInteger(value: number, name: string, min: number, max: number): number {
  if (!Number.isInteger(value) || value < min || value > max) throw new TypeError(`${name} must be an integer in ${min}..${max}`);
  return value;
}
