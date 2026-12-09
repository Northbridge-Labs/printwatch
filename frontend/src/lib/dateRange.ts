export type RangePreset = 7 | 30 | 90;

export const RANGE_PRESETS: RangePreset[] = [7, 30, 90];

/** Returns `{ start, end }` as `YYYY-MM-DD`, with `end` = today and `start` = end - `days`. */
export function rangeForPreset(days: RangePreset): { start: string; end: string } {
  const end = new Date();
  const start = new Date();
  start.setDate(start.getDate() - days);
  const toIso = (d: Date) => d.toISOString().slice(0, 10);
  return { start: toIso(start), end: toIso(end) };
}
