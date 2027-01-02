import { expect, it } from "vitest";
import { manilaDay, sampleTimes, timeLabel } from "./preview";

const now = new Date("2027-01-02T10:00:00+08:00");
it("switches days at Manila midnight", () =>
  expect(manilaDay(new Date("2027-01-02T16:00Z"))).toBe("2027-01-03"));
it("allows exactly two hours of notice", () =>
  expect(sampleTimes("2027-01-02", 720, now)).toEqual([720, 750, 1020]));
it("excludes past days and dates beyond the example window", () => {
  for (const n of [-1, 31]) expect(sampleTimes(manilaDay(now, n), 720, now)).toEqual([]);
});
it("leaves 90 minutes for dinner before closing", () =>
  expect(sampleTimes("2027-01-03", 1230, now).map(timeLabel)).toEqual([
    "7:30 PM",
    "8:00 PM",
    "8:30 PM",
  ]));
it("does not offer seating before or at the reopening deadline", () => {
  const beforeLunch = new Date("2027-01-02T08:00:00+08:00");
  const duringBreak = new Date("2027-01-02T15:00:00+08:00");
  expect(sampleTimes("2027-01-02", 600, beforeLunch)[0]).toBe(660);
  expect(sampleTimes("2027-01-02", 1020, duringBreak)[0]).toBe(1080);
});
it("allows the opening slot tomorrow if the restaurant is open now", () => {
  expect(sampleTimes("2027-01-03", 600, now)[0]).toBe(600);
});
it("offers no slots after the last booking cutoff", () => {
  expect(sampleTimes("2027-01-02", 1230, new Date("2027-01-02T18:31:00+08:00"))).toEqual([]);
});
