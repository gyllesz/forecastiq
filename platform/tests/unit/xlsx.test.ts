import { describe, expect, it } from "vitest";
import { buildXlsx } from "@/lib/xlsx";

// Reads a store-only zip back: name to bytes, and checks every CRC on the way.
function unzip(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = bytes.length - 22;
  while (view.getUint32(eocd, true) !== 0x06054b50) eocd--;
  const count = view.getUint16(eocd + 10, true);
  let at = view.getUint32(eocd + 16, true);
  const files: Record<string, string> = {};
  const decoder = new TextDecoder();
  for (let i = 0; i < count; i++) {
    expect(view.getUint32(at, true)).toBe(0x02014b50);
    const crc = view.getUint32(at + 16, true);
    const size = view.getUint32(at + 20, true);
    const nameLen = view.getUint16(at + 28, true);
    const extraLen = view.getUint16(at + 30, true);
    const commentLen = view.getUint16(at + 32, true);
    const local = view.getUint32(at + 42, true);
    const name = decoder.decode(bytes.subarray(at + 46, at + 46 + nameLen));
    const dataAt = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    const data = bytes.subarray(dataAt, dataAt + size);
    let c = ~0;
    for (const b of data) {
      c ^= b;
      for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
    expect((~c) >>> 0).toBe(crc);
    files[name] = decoder.decode(data);
    at += 46 + nameLen + extraLen + commentLen;
  }
  return files;
}

describe("xlsx export", () => {
  const files = unzip(
    buildXlsx([
      { name: "Forecast", rows: [["Month", "Orders forecast"], ["2026-01", 8837], ["2026-02", "override"]] },
      { name: "Commentary", rows: [["BRAND-A & <more> \"quoted\""]] },
    ]),
  );
  it("is a workbook with the parts Excel needs", () => {
    expect(Object.keys(files).sort()).toEqual([
      "[Content_Types].xml", "_rels/.rels", "xl/_rels/workbook.xml.rels", "xl/styles.xml",
      "xl/workbook.xml", "xl/worksheets/sheet1.xml", "xl/worksheets/sheet2.xml",
    ]);
    expect(files["xl/workbook.xml"]).toContain('name="Forecast"');
    expect(files["xl/workbook.xml"]).toContain('name="Commentary"');
  });
  it("keeps numbers as numbers and text as text", () => {
    expect(files["xl/worksheets/sheet1.xml"]).toContain('<c r="B2"><v>8837</v></c>');
    expect(files["xl/worksheets/sheet1.xml"]).toContain('<c r="A2" t="inlineStr"');
    expect(files["xl/worksheets/sheet1.xml"]).toContain(">override<");
  });
  it("escapes markup in cells", () => {
    expect(files["xl/worksheets/sheet2.xml"]).toContain("BRAND-A &amp; &lt;more&gt; &quot;quoted&quot;");
  });
  it("carries no run id, method name or file name", () => {
    const all = Object.values(files).join("\n");
    expect(all).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-/);
    expect(all).not.toMatch(/rolling_mean|calendar_ridge|flow_damped|\.xlsx/);
  });
});
