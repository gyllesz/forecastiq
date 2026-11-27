import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { buildXlsx } from "@/lib/xlsx";
import {
  buildCsv,
  sha256,
  checkSet,
  filesStatus,
  inspectFile,
  monthName,
  UploadError,
  type Classified,
} from "@/lib/upload";

const serial = (iso: string) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / 864e5 + 25569;
const enc = (text: string) => new TextEncoder().encode(text);

const INVOICE_HEAD = ["Posting Date", "Document Type", "Quantity", "Material #", "Profit Center: Short Text2", "Unit of Measure"];
const invoices = (rows: [string, string, number, string, string][]) =>
  buildXlsx([{ name: "Units sold", rows: [INVOICE_HEAD, ...rows.map((r) => [serial(r[0]), r[1], r[2], r[3], r[4], "EA"])] }]);

const wide = (label: string, months: string[], rows: [string, string, (number | string)[]][]) =>
  buildXlsx([
    {
      name: "Wide",
      rows: [
        ["Month", "", "", "", ...months.map(serial)],
        ["Brand", "Material", "Material Name", "Country", ...months.map(() => label)],
        ...rows.map(([brand, sku, values]) => [brand, sku, sku + " name", "AU", ...values]),
      ],
    },
  ]);

describe("file detection", () => {
  it("recognises purchases by invoice columns and reads the last month from RV and CV lines", async () => {
    const bytes = invoices([
      ["2025-05-03", "RV", -10, "S1", "ALPHA"],
      ["2025-06-20", "RV", -5, "S1", "ALPHA"],
      ["2025-06-28", "CV", 2, "S1", "ALPHA"],
      ["2025-09-01", "SA", 7, "S1", "ALPHA"],
    ]);
    const file = await inspectFile("purchases.xlsx", bytes);
    expect(file.kind).toBe("orders");
    expect(file.lastMonth).toBe("2025-06");
  });

  it("recognises pharmacy sales by its label and ignores trailing blank months", async () => {
    const bytes = wide("WS Sales Units", ["2025-04-30", "2025-05-31", "2025-06-30"], [["ALPHA", "S1", [5, 6, ""]]]);
    const file = await inspectFile("sales.xlsx", bytes);
    expect(file.kind).toBe("sales");
    expect(file.lastMonth).toBe("2025-05");
  });

  it("recognises wholesaler stock from days on hand", async () => {
    const bytes = wide("WS DOH", ["2025-04-30", "2025-05-31"], [["ALPHA", "S1", [20, 21]]]);
    const file = await inspectFile("stock.xlsx", bytes);
    expect(file.kind).toBe("stock");
    expect(file.lastMonth).toBe("2025-05");
  });

  it("reads a purchases CSV", async () => {
    const csv = ["Posting Date,Document Type,Quantity,Material #,Profit Center: Short Text2", "2025-03-04,RV,-9,S1,ALPHA", "2025-04-10,RV,-3,S1,ALPHA"].join("\n");
    const file = await inspectFile("orders.csv", enc(csv));
    expect(file.kind).toBe("orders");
    expect(file.lastMonth).toBe("2025-04");
  });

  it("reads a sales CSV with dates across the top", async () => {
    const csv = ["Month,,,,2025-01-31,2025-02-28", "Profit Centre,Material,Name,Country,WS Sales Units,WS Sales Units", "ALPHA,S1,n,AU,4,5"].join("\n");
    const file = await inspectFile("sales.csv", enc(csv));
    expect(file.kind).toBe("sales");
    expect(file.lastMonth).toBe("2025-02");
  });

  it("names months for the list", () => {
    expect(monthName("2025-06")).toBe("Jun 2025");
  });
});

describe("plain errors", () => {
  const msg = async (name: string, bytes: Uint8Array) => {
    try {
      await inspectFile(name, bytes);
    } catch (e) {
      expect(e).toBeInstanceOf(UploadError);
      return (e as Error).message;
    }
    throw new Error("expected an error");
  };

  it("rejects a file that is not CSV or Excel", async () => {
    expect(await msg("notes.pdf", enc("%PDF"))).toBe("notes.pdf is not a CSV or Excel file. Add .csv or .xlsx files.");
  });

  it("rejects an unreadable workbook and says how to fix it", async () => {
    expect(await msg("broken.xlsx", enc("not a zip"))).toBe(
      "broken.xlsx could not be opened. Open it in Excel, save it again as .xlsx or .csv, and add it.",
    );
  });

  it("rejects a file that is none of the three", async () => {
    const bytes = buildXlsx([{ name: "Other", rows: [["Name", "Age"], ["A", 3]] }]);
    expect(await msg("people.xlsx", bytes)).toMatch(/^people\.xlsx is not one of the three files\. Add orders/);
  });

  it("names the missing columns in a purchases file", async () => {
    const bytes = buildXlsx([{ name: "S", rows: [["Posting Date", "Quantity"], [serial("2025-01-01"), -1]] }]);
    expect(await msg("p.xlsx", bytes)).toBe(
      "p.xlsx looks like orders but is missing the columns Document Type, Material #, Profit Center: Short Text2. Export it again with every column.",
    );
  });

  it("rejects purchases with no order lines", async () => {
    const bytes = invoices([["2025-01-01", "SA", 3, "S1", "ALPHA"]]);
    expect(await msg("p.xlsx", bytes)).toBe("p.xlsx has no order lines. Order lines have document type RV or CV.");
  });

  it("rejects an empty workbook", async () => {
    const bytes = buildXlsx([{ name: "S", rows: [["x"]] }]);
    expect(await msg("e.xlsx", bytes)).toMatch(/^e\.xlsx is not one of the three files/);
  });
});

describe("file fingerprint", () => {
  it("works without crypto.subtle, as on a page opened over http on the network", async () => {
    const bytes = new Uint8Array(1000).map((_, i) => i % 251);
    const expected = await sha256(bytes);
    const real = globalThis.crypto;
    Object.defineProperty(globalThis, "crypto", { value: {}, configurable: true });
    try {
      expect(await sha256(bytes)).toBe(expected);
      expect(await sha256(enc("abc"))).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    } finally {
      Object.defineProperty(globalThis, "crypto", { value: real, configurable: true });
    }
  });
});

describe("the set of three", () => {
  const mk = (kind: Classified["kind"], name: string): Classified =>
    ({ kind, name, lastMonth: "2025-06", data: {} }) as Classified;

  it("is ready with one of each", () => {
    expect(checkSet([mk("orders", "a"), mk("sales", "b"), mk("stock", "c")])).toEqual({ ready: true, missing: [], problems: [] });
  });

  it("lists what is missing", () => {
    const r = checkSet([mk("orders", "a")]);
    expect(r.ready).toBe(false);
    expect(r.missing).toEqual(["sales", "stock"]);
  });

  it("flags two files of the same kind", () => {
    const r = checkSet([mk("orders", "a.xlsx"), mk("orders", "b.xlsx"), mk("sales", "c"), mk("stock", "d")]);
    expect(r.ready).toBe(false);
    expect(r.problems).toEqual(["a.xlsx and b.xlsx are both orders. Remove one."]);
  });
});

describe("the engine CSV", () => {
  it("builds monthly rows per brand with stock from days on hand", async () => {
    const orders = await inspectFile(
      "p.xlsx",
      invoices([
        ["2025-01-05", "RV", -100, "S1", "ALPHA"],
        ["2025-03-05", "RV", -300, "S1", "ALPHA"],
        ["2025-03-09", "CV", 10, "S1", "ALPHA"],
      ]),
    );
    const sales = await inspectFile("s.xlsx", wide("WS Sales Units", ["2025-01-31", "2025-02-28", "2025-03-31"], [["ALPHA", "S1", [90, 80, 62]]]));
    const stock = await inspectFile("d.xlsx", wide("WS DOH", ["2025-01-31", "2025-02-28", "2025-03-31"], [["ALPHA", "S1", [31, 28, 31]]]));
    const out = buildCsv({ orders, sales, stock });
    const lines = out.csv.trim().split("\n");
    expect(lines[0]).toBe("date,product,sell_in,sell_out,soh");
    // Missing order months are zero; returns are not orders.
    expect(lines.slice(1)).toEqual(["2025-01-01,ALPHA,100,90,90", "2025-02-01,ALPHA,0,80,80", "2025-03-01,ALPHA,300,62,62"]);
    expect(out.mapping).toEqual({ date: "date", product: "product", sell_in: "sell_in", sell_out: "sell_out", soh: "soh" });
    expect(out.notes).toEqual([]);
  });

  it("leaves stock out when it does not cover every order month, and says so", async () => {
    const orders = await inspectFile(
      "p.xlsx",
      invoices([
        ["2025-01-05", "RV", -100, "S1", "ALPHA"],
        ["2025-02-05", "RV", -100, "S1", "ALPHA"],
        ["2025-03-05", "RV", -100, "S1", "ALPHA"],
      ]),
    );
    const sales = await inspectFile("s.xlsx", wide("WS Sales Units", ["2025-03-31"], [["ALPHA", "S1", [60]]]));
    const stock = await inspectFile("d.xlsx", wide("WS DOH", ["2025-03-31"], [["ALPHA", "S1", [31]]]));
    const out = buildCsv({ orders, sales, stock });
    expect(out.csv.split("\n")[0]).toBe("date,product,sell_in");
    expect(out.mapping).toEqual({ date: "date", product: "product", sell_in: "sell_in" });
    expect(out.notes[0]).toMatch(/Pharmacy sales and stock start after the first order month/);
  });
});

const DATA = join(import.meta.dirname, "..", "fixtures", "upload");
describe("the invented demo workbooks", () => {
  const read = (name: string) => new Uint8Array(readFileSync(join(DATA, name)));
  it("are told apart, all run to Jun 2025 and build one monthly table", async () => {
    const p = await inspectFile("orders.xlsx", read("orders.xlsx"));
    const s = await inspectFile("pharmacy-sales.xlsx", read("pharmacy-sales.xlsx"));
    const d = await inspectFile("wholesaler-stock.xlsx", read("wholesaler-stock.xlsx"));
    expect([p.kind, s.kind, d.kind]).toEqual(["orders", "sales", "stock"]);
    expect([p.lastMonth, s.lastMonth, d.lastMonth]).toEqual(["2025-06", "2025-06", "2025-06"]);
    expect(checkSet([p, s, d]).ready).toBe(true);
    expect(filesStatus([p, s, d])?.text).toBe("All three files run to Jun 2025.");
    const out = buildCsv({ orders: p, sales: s, stock: d });
    expect(out.csv.split("\n").length).toBeGreaterThan(50);
  }, 120000);
});
