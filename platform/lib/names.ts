// Names as Alex reads them. The data keeps its keys ("BRAND-A", "BRAND-A 10MG TABLET X28"); the
// screens and copied text show words ("Brand A", "Brand A 10 mg tablet, 28").

/** "BRAND-A" reads "Brand A"; any other name is left as it is. */
export function brandName(key: string) {
  const m = key.match(/^BRAND-([A-Z0-9]+)$/);
  return m ? `Brand ${m[1]}` : key;
}

const UNIT: Record<string, string> = { MG: "mg", ML: "mL", MCG: "mcg", G: "g" };

/** "BRAND-A 10MG TABLET X28" reads "Brand A 10 mg tablet, 28". */
export function productName(name: string) {
  const words = name.trim().split(/\s+/);
  if (!words.length || !/^BRAND-/.test(words[0])) return name;
  const out = [brandName(words[0])];
  for (const w of words.slice(1)) {
    const dose = w.match(/^(\d+(?:\.\d+)?)(MG|ML|MCG|G)$/);
    const pack = w.match(/^X(\d+)$/);
    if (dose) out.push(`${dose[1]} ${UNIT[dose[2]]}`);
    else if (pack) out[out.length - 1] += `, ${pack[1]}`;
    else out.push(w.toLowerCase());
  }
  return out.join(" ");
}
