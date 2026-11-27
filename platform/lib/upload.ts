// The Upload step: read the monthly files in the browser, tell them apart, find the last month
// of each, and send them to the engine. Parsing is local so a wrong file is caught before
// anything is sent.

import { detailOf, Engine, EngineDown, liveTransport, type Transport } from "./engine";
import { monthLabel } from "./format";
import { rememberDataset, WORKBOOK_ROUTE } from "./session";
import type { Dataset } from "./contract";

export type Kind = "orders" | "sales" | "stock";
export const KINDS: Kind[] = ["orders", "sales", "stock"];
export const KIND_LABEL: Record<Kind, string> = {
  orders: "Orders",
  sales: "Pharmacy sales",
  stock: "Wholesaler stock",
};
const KIND_PLAIN: Record<Kind, string> = {
  orders: "orders",
  sales: "pharmacy sales",
  stock: "wholesaler stock",
};

export class UploadError extends Error {}

type Cell = string | number | null;
type Rows = Cell[][];
interface Sheet {
  name: string;
  rows: Rows;
}

// month "YYYY-MM" -> units
type Monthly = Map<string, number>;
export interface OrdersData {
  brands: Map<string, Monthly>;
}
export interface WideData {
  // key: "brand|sku" -> month -> value (null when blank)
  series: Map<string, { brand: string; sku: string; values: Map<string, number | null> }>;
  /** Stock only: days on hand, or units. */
  unit?: "days" | "units";
}
export interface Classified {
  kind: Kind;
  name: string;
  /** "YYYY-MM": the last month the data runs to. */
  lastMonth: string;
  sha256: string;
  data: OrdersData | WideData;
}

export const monthName = (month: string) => monthLabel(month);

// ---------------------------------------------------------------- reading files

const textDecoder = new TextDecoder();

async function inflate(data: Uint8Array) {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function unzip(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = bytes.length - 22;
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error("not a zip");
  const count = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true);
  const entries = new Map<string, () => Promise<Uint8Array>>();
  for (let i = 0; i < count; i++) {
    if (view.getUint32(at, true) !== 0x02014b50) throw new Error("bad zip");
    const method = view.getUint16(at + 10, true);
    const size = view.getUint32(at + 20, true);
    const nameLen = view.getUint16(at + 28, true);
    const extraLen = view.getUint16(at + 30, true);
    const commentLen = view.getUint16(at + 32, true);
    const local = view.getUint32(at + 42, true);
    const name = textDecoder.decode(bytes.subarray(at + 46, at + 46 + nameLen));
    const dataAt = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    const slice = bytes.subarray(dataAt, dataAt + size);
    entries.set(name, async () => (method === 0 ? slice : method === 8 ? inflate(slice) : Promise.reject(new Error("method"))));
    at += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

const unescapeXml = (s: string) =>
  s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&amp;/g, "&");

const attr = (tag: string, name: string) => new RegExp(`\\b${name}="([^"]*)"`).exec(tag)?.[1];

function columnIndex(ref: string) {
  let n = 0;
  for (const ch of ref) {
    const c = ch.charCodeAt(0);
    if (c < 65 || c > 90) break;
    n = n * 26 + (c - 64);
  }
  return n - 1;
}

async function readXlsx(bytes: Uint8Array): Promise<Sheet[]> {
  const files = await unzip(bytes);
  const read = async (name: string) => {
    const f = files.get(name);
    return f ? textDecoder.decode(await f()) : null;
  };
  const workbook = await read("xl/workbook.xml");
  if (!workbook) throw new Error("no workbook");
  const rels = (await read("xl/_rels/workbook.xml.rels")) ?? "";
  const targets = new Map<string, string>();
  for (const m of rels.matchAll(/<Relationship\b[^>]*>/g)) {
    const id = attr(m[0], "Id");
    const target = attr(m[0], "Target");
    if (id && target) targets.set(id, target.startsWith("/") ? target.slice(1) : "xl/" + target);
  }
  const shared: string[] = [];
  const sst = await read("xl/sharedStrings.xml");
  if (sst)
    for (const m of sst.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)) {
      const text = m[1].replace(/<rPh\b[\s\S]*?<\/rPh>/g, "");
      let out = "";
      for (const t of text.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)) out += t[1];
      shared.push(unescapeXml(out));
    }
  const sheets: Sheet[] = [];
  for (const m of workbook.matchAll(/<sheet\b[^>]*>/g)) {
    const name = unescapeXml(attr(m[0], "name") ?? "");
    const rid = attr(m[0], "r:id");
    const path = rid ? targets.get(rid) : undefined;
    const xml = path ? await read(path) : null;
    if (!xml) continue;
    const rows: Rows = [];
    let next = 0;
    for (const row of xml.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
      const r = attr(row[1], "r");
      const index = r ? Number(r) - 1 : next;
      next = index + 1;
      const cells: Cell[] = [];
      for (const c of (row[2] ?? "").matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const ref = attr(c[1], "r");
        const col = ref ? columnIndex(ref) : cells.length;
        const type = attr(c[1], "t");
        const body = c[2] ?? "";
        let value: Cell = null;
        if (type === "inlineStr") {
          let out = "";
          for (const t of body.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)) out += t[1];
          value = unescapeXml(out);
        } else {
          const v = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1];
          if (v !== undefined) {
            if (type === "s") value = shared[Number(v)] ?? null;
            else if (type === "str") value = unescapeXml(v);
            else if (type === "b" || type === "e") value = null;
            else value = Number.isFinite(Number(v)) ? Number(v) : null;
          }
        }
        while (cells.length < col) cells.push(null);
        cells[col] = value;
      }
      rows[index] = cells;
    }
    for (let i = 0; i < rows.length; i++) rows[i] ??= [];
    sheets.push({ name, rows });
  }
  return sheets;
}

function parseCsv(text: string): Rows {
  const rows: Rows = [];
  let row: Cell[] = [];
  let cell = "";
  let quoted = false;
  const push = () => {
    row.push(cell === "" ? null : cell);
    cell = "";
  };
  const text2 = text.replace(/^﻿/, "");
  for (let i = 0; i < text2.length; i++) {
    const ch = text2[i];
    if (quoted) {
      if (ch === '"' && text2[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") push();
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text2[i + 1] === "\n") i++;
      push();
      rows.push(row);
      row = [];
    } else cell += ch;
  }
  if (cell !== "" || row.length) {
    push();
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c !== null));
}

// ---------------------------------------------------------------- cells

const pad = (n: number) => String(n).padStart(2, "0");
const monthOf = (d: Date) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}`;

/** A date cell as a month: an Excel date number, or text such as 2025-06-30, 20250630 or 30/06/2025. */
function toMonth(cell: Cell): string | null {
  if (typeof cell === "number") {
    if (cell >= 30000 && cell < 80000) return monthOf(new Date(Math.round((cell - 25569) * 864e5)));
    if (cell >= 19000101 && cell <= 21001231) return toMonth(String(cell));
    return null;
  }
  if (typeof cell !== "string") return null;
  const s = cell.trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s) ?? /^(\d{4})(\d{2})(\d{2})$/.exec(s);
  if (m && +m[2] >= 1 && +m[2] <= 12) return `${m[1]}-${m[2]}`;
  m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})/.exec(s);
  if (m && +m[2] >= 1 && +m[2] <= 12) return `${m[3]}-${pad(+m[2])}`;
  return null;
}

const asNumber = (cell: Cell): number | null => {
  if (typeof cell === "number") return Number.isFinite(cell) ? cell : null;
  if (typeof cell === "string" && cell.trim() !== "") {
    const n = Number(cell.replace(/,/g, ""));
    return Number.isFinite(n) ? n : null;
  }
  return null;
};

const norm = (cell: Cell) => String(cell ?? "").trim().toLowerCase();

// ---------------------------------------------------------------- classification

const ORDER_COLUMNS = ["Posting Date", "Document Type", "Quantity", "Material #", "Profit Center: Short Text2"];
const NOT_ONE =
  (name: string) =>
    `${name} is not one of the three files. Add orders (invoice lines with Posting Date, Quantity and Material #), pharmacy sales and wholesaler stock (months across the top).`;

function asOrders(name: string, sheet: Sheet): { last: string; data: OrdersData } | null {
  const headAt = sheet.rows.slice(0, 20).findIndex((r) => r.some((c) => norm(c) === "posting date"));
  if (headAt < 0) return null;
  const head = sheet.rows[headAt].map(norm);
  const missing = ORDER_COLUMNS.filter((c) => !head.includes(c.toLowerCase()));
  if (missing.length)
    throw new UploadError(
      `${name} looks like ${KIND_PLAIN.orders} but is missing the columns ${missing.join(", ")}. Export it again with every column.`,
    );
  const col = (c: string) => head.indexOf(c.toLowerCase());
  const [iDate, iType, iQty, , iBrand] = ORDER_COLUMNS.map(col);
  const brands = new Map<string, Monthly>();
  let last: string | null = null;
  for (let r = headAt + 1; r < sheet.rows.length; r++) {
    const row = sheet.rows[r];
    const type = String(row[iType] ?? "").trim().toUpperCase();
    if (type !== "RV" && type !== "CV") continue;
    const month = toMonth(row[iDate]);
    const qty = asNumber(row[iQty]);
    if (!month || qty === null)
      throw new UploadError(`${name} has an order line in row ${r + 1} with no readable Posting Date or Quantity. Fix that row and add the file again.`);
    if (last === null || month > last) last = month;
    if (type === "CV") continue;
    if (qty > 0)
      throw new UploadError(`${name} has an order line in row ${r + 1} with a positive quantity. Invoice lines (RV) should be negative. Export the units file again.`);
    const brand = String(row[iBrand] ?? "").trim() || "UNASSIGNED";
    const months = brands.get(brand) ?? new Map<string, number>();
    months.set(month, (months.get(month) ?? 0) - qty);
    brands.set(brand, months);
  }
  if (last === null) throw new UploadError(`${name} has no order lines. Order lines have document type RV or CV.`);
  return { last, data: { brands } };
}

function asWide(name: string, sheet: Sheet): { kind: Kind; last: string; data: WideData } | null {
  const rows = sheet.rows;
  const dateAt = rows.slice(0, 6).findIndex((r) => r.filter((c, i) => i >= 2 && toMonth(c) !== null).length >= 1);
  if (dateAt < 0) return null;
  const dateRow = rows[dateAt];
  const labelRow = rows[dateAt + 1] ?? [];
  const columns: { index: number; month: string }[] = [];
  dateRow.forEach((c, i) => {
    const month = i >= 2 ? toMonth(c) : null;
    if (month) columns.push({ index: i, month });
  });
  const labels = columns.map((c) => norm(labelRow[c.index]));
  const has = (re: RegExp) => labels.some((l) => re.test(l));
  let kind: Kind;
  let unit: "days" | "units" | undefined;
  if (has(/doh|days/)) [kind, unit] = ["stock", "days"];
  else if (has(/sales|sell.?out/)) kind = "sales";
  else if (has(/soh|stock|inventory/)) [kind, unit] = ["stock", "units"];
  else return null;
  const series = new Map<string, { brand: string; sku: string; values: Map<string, number | null> }>();
  let last: string | null = null;
  for (let r = dateAt + 2; r < rows.length; r++) {
    const row = rows[r];
    if (row[1] === null || row[1] === undefined || String(row[1]).trim() === "") continue;
    const brand = String(row[0] ?? "").trim() || "UNASSIGNED";
    const sku = String(row[1]).trim();
    const values = new Map<string, number | null>();
    for (const { index, month } of columns) {
      const v = asNumber(row[index] ?? null);
      values.set(month, v);
      if (v !== null && (last === null || month > last)) last = month;
    }
    series.set(`${brand}|${sku}`, { brand, sku, values });
  }
  if (last === null) throw new UploadError(`${name} has no figures under the month columns. Add the file with its numbers filled in.`);
  return { kind, last, data: { series, unit } };
}

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74,
  0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d,
  0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e,
  0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5,
  0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

/** SHA-256 in plain code, for pages opened over http on the local network, where crypto.subtle is absent. */
function sha256Plain(bytes: Uint8Array) {
  const h = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const padded = new Uint8Array(((bytes.length + 9 + 63) >> 6) << 6);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 8, Math.floor(bytes.length / 0x20000000));
  view.setUint32(padded.length - 4, (bytes.length << 3) >>> 0);
  const w = new Uint32Array(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));
  for (let i = 0; i < padded.length; i += 64) {
    for (let t = 0; t < 16; t++) w[t] = view.getUint32(i + t * 4);
    for (let t = 16; t < 64; t++) {
      const s0 = rotr(w[t - 15], 7) ^ rotr(w[t - 15], 18) ^ (w[t - 15] >>> 3);
      const s1 = rotr(w[t - 2], 17) ^ rotr(w[t - 2], 19) ^ (w[t - 2] >>> 10);
      w[t] = (w[t - 16] + s0 + w[t - 7] + s1) | 0;
    }
    let [a, b, c, d, e, f, g, hh] = h;
    for (let t = 0; t < 64; t++) {
      const t1 = (hh + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + K[t] + w[t]) | 0;
      const t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      [hh, g, f, e, d, c, b, a] = [g, f, e, (d + t1) | 0, c, b, a, (t1 + t2) | 0];
    }
    [a, b, c, d, e, f, g, hh].forEach((v, k) => (h[k] = (h[k] + v) | 0));
  }
  return [...h].map((v) => (v >>> 0).toString(16).padStart(8, "0")).join("");
}

export async function sha256(bytes: Uint8Array) {
  if (!globalThis.crypto?.subtle) return sha256Plain(bytes);
  const digest = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function inspectFile(name: string, bytes: Uint8Array): Promise<Classified> {
  const lower = name.toLowerCase();
  const csv = lower.endsWith(".csv");
  if (!csv && !lower.endsWith(".xlsx")) throw new UploadError(`${name} is not a CSV or Excel file. Add .csv or .xlsx files.`);
  let sheets: Sheet[];
  try {
    sheets = csv ? [{ name, rows: parseCsv(textDecoder.decode(bytes)) }] : await readXlsx(bytes);
  } catch {
    throw new UploadError(`${name} could not be opened. Open it in Excel, save it again as .xlsx or .csv, and add it.`);
  }
  for (const sheet of sheets) {
    const orders = asOrders(name, sheet);
    if (orders) return { kind: "orders", name, lastMonth: orders.last, sha256: await sha256(bytes), data: orders.data };
  }
  for (const sheet of sheets) {
    const wide = asWide(name, sheet);
    if (wide) return { kind: wide.kind, name, lastMonth: wide.last, sha256: await sha256(bytes), data: wide.data };
  }
  throw new UploadError(NOT_ONE(name));
}

const COUNT_WORDS: Record<number, string> = { 1: "The file runs", 2: "Both files run", 3: "All three files run" };

/** A kind as the subject of a sentence, with its verb: "Pharmacy sales end", "Wholesaler stock ends". */
const SUBJECT: Record<Kind, [string, string]> = { orders: ["orders", "end"], sales: ["pharmacy sales", "end"], stock: ["wholesaler stock", "ends"] };
const runs = (kind: Kind) => (kind === "stock" ? "runs" : "run");
const cap = (s: string) => s[0].toUpperCase() + s.slice(1);
const listWords = (items: string[]) => (items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`);

/**
 * The one status sentence under the file list once the files are read: green when they all run to
 * the same month, coral when one ends early. There is no separate note on the file row.
 */
export function filesStatus(files: Classified[]): { text: string; tone: "good" | "warn" } | null {
  if (!files.length) return null;
  const latest = files.map((f) => f.lastMonth).sort().at(-1)!;
  const early = files.filter((f) => f.lastMonth < latest);
  if (!early.length) return { text: `${COUNT_WORDS[files.length] ?? "All files run"} to ${monthLabel(latest)}.`, tone: "good" };
  const months = [...new Set(early.map((f) => f.lastMonth))].sort().reverse();
  const parts = months.map((m) => {
    const kinds = early.filter((f) => f.lastMonth === m).map((f) => f.kind);
    const verb = kinds.length > 1 ? "end" : SUBJECT[kinds[0]][1];
    return `${listWords(kinds.map((k) => SUBJECT[k][0]))} ${verb} ${monthLabel(m)}`;
  });
  const rest = files.filter((f) => f.lastMonth === latest);
  const others =
    early.length === 1
      ? rest.length > 1 ? `the others run to ${monthLabel(latest)}` : `the other runs to ${monthLabel(latest)}`
      : `${listWords(rest.map((f) => SUBJECT[f.kind][0]))} ${rest.length > 1 ? "run" : runs(rest[0].kind)} to ${monthLabel(latest)}`;
  return { text: `${cap([...parts, others].join(", "))}.`, tone: "warn" };
}

export function checkSet(files: Classified[]) {
  const problems: string[] = [];
  for (const kind of KINDS) {
    const same = files.filter((f) => f.kind === kind);
    if (same.length > 1) problems.push(`${same.map((f) => f.name).join(" and ")} are both ${KIND_PLAIN[kind]}. Remove one.`);
  }
  const missing = KINDS.filter((k) => !files.some((f) => f.kind === k));
  return { ready: !missing.length && !problems.length, missing, problems };
}

// ---------------------------------------------------------------- the CSV for the engine

export interface FileSet {
  orders: Classified;
  sales: Classified;
  stock: Classified;
}

const daysIn = (month: string) => new Date(Date.UTC(+month.slice(0, 4), +month.slice(5, 7), 0)).getUTCDate();
const num = (n: number) => String(Math.round(n * 1e6) / 1e6);

function monthsBetween(first: string, last: string) {
  const out: string[] = [];
  let y = +first.slice(0, 4);
  let m = +first.slice(5, 7);
  while (`${y}-${pad(m)}` <= last) {
    out.push(`${y}-${pad(m)}`);
    if (++m > 12) [y, m] = [y + 1, 1];
  }
  return out;
}

/**
 * Monthly rows per brand: orders (missing months are zero, returns are not orders), pharmacy
 * sales, and stock. Days on hand is days, not units: stock = days x monthly sales / days in month,
 * summed over SKUs, as the engine's workbook loader does. Stock and sales are sent only when they cover every
 * order month, because the engine refuses blank cells.
 */
export function buildCsv(set: FileSet) {
  const orders = set.orders.data as OrdersData;
  const sales = set.sales.data as WideData;
  const stock = set.stock.data as WideData;
  const all = [...orders.brands.values()].flatMap((m) => [...m.keys()]).sort();
  const months = monthsBetween(all[0], all[all.length - 1]);
  const rows: { brand: string; month: string; sellIn: number; sellOut: number | null; soh: number | null }[] = [];
  for (const [brand, monthly] of [...orders.brands].sort(([a], [b]) => a.localeCompare(b))) {
    if (months.length < 3) continue;
    const skus = new Set([...sales.series.values(), ...stock.series.values()].filter((s) => s.brand === brand).map((s) => s.sku));
    for (const month of months) {
      let sellOut: number | null = 0;
      let soh: number | null = 0;
      if (!skus.size) [sellOut, soh] = [null, null];
      for (const sku of skus) {
        const out = sales.series.get(`${brand}|${sku}`)?.values.get(month) ?? null;
        const level = stock.series.get(`${brand}|${sku}`)?.values.get(month) ?? null;
        sellOut = sellOut === null || out === null ? null : sellOut + out;
        const units = level === null ? null : stock.unit === "units" ? level : out === null ? null : (level * out) / daysIn(month);
        soh = soh === null || units === null ? null : soh + units;
      }
      rows.push({ brand, month, sellIn: monthly.get(month) ?? 0, sellOut, soh });
    }
  }
  const complete = rows.length > 0 && rows.every((r) => r.sellOut !== null && r.soh !== null);
  const notes: string[] = [];
  if (!complete) {
    const first = rows.find((r) => r.sellOut !== null && r.soh !== null)?.month;
    notes.push(
      first && first > months[0]
        ? "Pharmacy sales and stock start after the first order month, so this forecast uses orders only."
        : "Pharmacy sales and stock do not cover every order month, so this forecast uses orders only.",
    );
  }
  const head = complete ? "date,product,sell_in,sell_out,soh" : "date,product,sell_in";
  const lines = rows.map((r) =>
    [`${r.month}-01`, r.brand.includes(",") ? `"${r.brand}"` : r.brand, num(r.sellIn), ...(complete ? [num(r.sellOut!), num(r.soh!)] : [])].join(","),
  );
  return {
    csv: [head, ...lines].join("\n") + "\n",
    mapping: complete
      ? { date: "date", product: "product", sell_in: "sell_in", sell_out: "sell_out", soh: "soh" }
      : { date: "date", product: "product", sell_in: "sell_in" },
    notes,
  };
}

// ---------------------------------------------------------------- the engine

export interface Built {
  datasetId: string;
  via: "workbooks" | "upload";
  notes: string[];
}

const DOWN = new EngineDown().message;

/**
 * Build the dataset through the app's own engine connection, so it works live and on saved data.
 * When the three files are the workbooks the engine holds (same bytes), the engine's workbook
 * route is used: it runs the full analysis (each brand's month, wholesaler breakdown). Any other
 * set goes up as one monthly CSV, which a live engine forecasts from the files alone.
 */
export async function buildForecast(set: FileSet, engine: Engine = new Engine(liveTransport())): Promise<Built> {
  // Reading the workbooks can take a while on a cold engine: allow two minutes when live.
  const transport: Transport = engine.mode === "live" ? liveTransport("/engine", 120000) : engine.transport;
  try {
    const probe = await transport.send("POST", WORKBOOK_ROUTE, undefined, { frequency: "monthly" });
    const body = probe.body as { id?: string; lilly_sources?: Record<string, { sha256: string }> };
    if (probe.status === 201 && body.id && body.lilly_sources) {
      const theirs = new Set(Object.values(body.lilly_sources).map((s) => s.sha256));
      if ([set.orders, set.sales, set.stock].every((f) => theirs.has(f.sha256))) {
        rememberDataset(body as unknown as Dataset);
        return { datasetId: body.id, via: "workbooks", notes: [] };
      }
    }
  } catch (error) {
    if (error instanceof EngineDown) throw new UploadError(DOWN);
    throw new UploadError("The forecast could not be built. Try again.");
  }
  if (engine.mode !== "live")
    throw new UploadError("These files are not the saved data, and saved data cannot take new files. Start the engine to forecast them.");
  const { csv, mapping, notes } = buildCsv(set);
  const form = new FormData();
  form.append("files", new Blob([csv], { type: "text/csv" }), "monthly.csv");
  form.append("mapping", JSON.stringify(mapping));
  let response: Response;
  try {
    response = await fetch("/engine/datasets", { method: "POST", body: form });
  } catch {
    throw new UploadError(DOWN);
  }
  const body = await response.json().catch(() => ({}));
  if (response.status === 502) throw new UploadError(DOWN);
  if (response.status !== 201 || !body.id)
    throw new UploadError(`The engine could not use these files. ${detailOf(body) || "Check them and add them again."}`);
  rememberDataset(body as Dataset);
  return { datasetId: body.id as string, via: "upload", notes };
}
