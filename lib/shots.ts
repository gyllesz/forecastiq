import sizes from "./shot-sizes.json";

/**
 * One image slot per app step. Files live in public/shots/<slot>-{phone,desktop}.png and are
 * written by scripts/prepare-shots.py, which also writes the sizes. Phones get the 390 px capture;
 * desktops get a cropped panel so the text stays readable.
 */
export type Slot = "hero" | "upload" | "snapshot" | "plan" | "sheet" | "report";

export type Shot = {
  slot: Slot;
  alt: string;
  phone: { src: string; width: number; height: number };
  desktop: { src: string; width: number; height: number };
};

function shot(slot: Slot, alt: string): Shot {
  const phone = sizes[`${slot}-phone`];
  const desktop = sizes[`${slot}-desktop`];
  return {
    slot,
    alt,
    phone: { src: `/shots/${slot}-phone.png`, width: phone.width / 2, height: phone.height / 2 },
    desktop: { src: `/shots/${slot}-desktop.png`, width: desktop.width / 2, height: desktop.height / 2 },
  };
}

export const hero = shot(
  "hero",
  "Brand A panel: June orders fell 65% to 3,487 units while pharmacies still sold 9,929 units, and wholesalers ran stock down to 13.8 days against a usual 32.7 days. A bar chart compares monthly orders with pharmacy sales, January to June, on an axis labelled Units. Invented data.",
);

export type Step = { title: string; text: string; shot: Shot };

export const steps: Step[] = [
  {
    title: "Upload",
    text: "Load the month's orders, pharmacy sales and wholesaler stock, as CSV or Excel. The forecast builds once all three files are read.",
    shot: shot("upload", "Upload step with a button to upload the month's files, three files listed (orders, pharmacy sales, wholesaler stock) and the line All three files run to Jun 2025. Invented data."),
  },
  {
    title: "Snapshot",
    text: "Last month in one sentence: orders, pharmacy sales and wholesaler stock. Each brand is marked as real demand, stocking up or using stock.",
    shot: shot("snapshot", "All brands in June: Brand A, D and E running stock down, Brand B stocking up (orders 52% over pharmacy sales), Brands C and F real demand. Brands are flagged when orders and pharmacy sales differ by more than 15%. Invented data."),
  },
  {
    title: "Plan",
    text: "The next 12 months per brand, with an 80% range, revenue at an assumed price, and external factors Alex adds.",
    shot: shot("plan", "Plan for Brand A: forecast and likely range in units for each month from Jul 2025 to Jun 2026, with a year total of 106,900 units, a Change a month's forecast button, an External factors panel with an Add a factor button and a How was this worked out? section. Invented data."),
  },
  {
    title: "Change a month",
    text: "Alex overrides a month as a share or in units, with a reason. Other months rescale so the year adds up, and the change is kept in the history.",
    shot: shot("sheet", "Change a month's forecast panel for Brand A: July 2025 set to 8,360 units, 7.8% of the year, with the note Wholesaler One shifts its July order into August and a Save button. Invented data."),
  },
  {
    title: "Report",
    text: "A summary for leadership, figures for finance and supply, and one copy into Excel.",
    shot: shot("report", "Report for Brand A: next 12 months 107,716 units and A$9,484,998, a June 2025 summary, figures for finance (2024 total 114,049 units, 2025 expected 107,303 units, change on 2024 minus 5.9%) and for supply (July 2025 forecast 8,360 units, range 5,934 to 10,786 units), with Copy for Excel and Save as submitted version buttons. Invented data."),
  },
];
