// Sample hours only. Live inventory requires a server transaction.
export const times = [
  ...Array.from({ length: 6 }, (_, i) => 600 + 30 * i),
  ...Array.from({ length: 8 }, (_, i) => 1020 + 30 * i),
];
export function timeLabel(t: number) {
  const h = Math.floor(t / 60);
  return `${h % 12 || 12}:${t % 60 === 0 ? "00" : "30"}${h >= 12 ? " PM" : " AM"}`;
}
export function manilaDay(now: Date, offset = 0) {
  return new Date(now.getTime() + 3600000 * (8 + 24 * offset)).toISOString().slice(0, 10);
}
export function sampleTimes(day: string, preferred: number, now: Date) {
  if (!day || day < manilaDay(now) || day > manilaDay(now, 30)) return [];
  const midnight = Date.parse(`${day}T00:00:00+08:00`);
  // Near-term holds must end strictly before seating, including after a break.
  const minute = 60_000;
  const elapsed = (now.getTime() - midnight) / minute;
  const localMinutes = ((elapsed % 1440) + 1440) % 1440;
  const dayStart = elapsed - localMinutes;
  let reviewStart = elapsed;
  if (localMinutes < 600) reviewStart = dayStart + 600;
  else if (localMinutes >= 840 && localMinutes < 1020) reviewStart = dayStart + 1020;
  else if (localMinutes >= 1320) reviewStart = dayStart + 1440 + 600;
  const reviewEnd = reviewStart + 30;
  return times
    .filter((t) => t - elapsed >= 120 && (t - elapsed > 1440 || t > reviewEnd))
    .sort((a, b) => Math.abs(a - preferred) - Math.abs(b - preferred) || a - b)
    .slice(0, 3)
    .sort((a, b) => a - b);
}
