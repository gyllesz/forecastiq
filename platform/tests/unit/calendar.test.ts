import { describe, expect, it } from "vitest";
import { calendarRows, type Week } from "@/lib/weekly";

const weeks: Week[] = [
  { date: "2025-06-30", forecast: 1625, families: { eofy: -142, public_holidays: 0 } },
  { date: "2025-07-07", forecast: 1625, families: { public_holidays: -309, eofy: 432 } },
  { date: "2025-07-21", forecast: 1625, families: { public_holidays: 0.4, eofy: 0 } },
  { date: "2025-07-28", forecast: 1625 },
];

describe("calendarRows", () => {
  it("keeps only weeks with a dated event and shows that event's effect", () => {
    expect(calendarRows(weeks)).toEqual([
      { date: "2025-06-30", net: -142, effects: [{ label: "End of financial year", value: -142 }], events: ["End of financial year"] },
    ]);
  });

  it("drops weeks that only carry an engine pattern with no dated event", () => {
    expect(calendarRows([{ date: "2025-08-04", forecast: 1, families: { public_holidays: -300 } }])).toEqual([]);
  });

  it("keeps a dated event even when the engine sent no effect for it", () => {
    expect(calendarRows([{ date: "2025-12-22", forecast: 1 }])).toEqual([
      { date: "2025-12-22", net: 0, effects: [], events: ["Christmas Day", "Boxing Day"] },
    ]);
  });
});

import { withCalendar } from "@/lib/weekly";

describe("withCalendar", () => {
  it("adds each week's rounded calendar effects to the forecast and names the reasons", () => {
    expect(withCalendar(weeks.slice(0, 2))).toEqual([
      { date: "2025-06-30", base: 1625, units: 1483, change: -142, reasons: ["End of financial year"] },
      { date: "2025-07-07", base: 1625, units: 1748, change: 123, reasons: ["End of financial year", "Public holidays"] },
    ]);
  });

  it("never goes below zero and leaves weeks without effects unchanged", () => {
    expect(withCalendar([{ date: "2025-07-28", forecast: 50, families: { eofy: -80 } }, { date: "2025-08-04", forecast: 1625 }])).toEqual([
      { date: "2025-07-28", base: 50, units: 0, change: -50, reasons: ["End of financial year"] },
      { date: "2025-08-04", base: 1625, units: 1625, change: 0, reasons: [] },
    ]);
  });
});
