"use client";
// The 12-month split behind Plan and Report, and the sheet that changes one month (units with a
// note, and the month's history).
import { useEffect, useRef, useState } from "react";
import type { Ctx } from "../app";
import { Btn } from "../kit";
import type { Note, Override, PhasingProduct } from "@/lib/contract";
import { monthLabel, number } from "@/lib/format";
import { rangeLabel, splitRows, type Cover, type SplitRow } from "@/lib/monthly";
import { parseUnits, plainDetail } from "@/lib/rules";
import { historyLine, shareOfYear } from "@/lib/simple";
import { brandName } from "@/lib/names";

/** Rows of the 12-month split. Report passes `handover` so a what-if never reaches it. */
export function useSplit(ctx: Ctx, handover = false) {
  const { session, bundle, brand, plan } = ctx;
  const phasing: PhasingProduct | undefined =
    session.phasing.state === "ok" ? session.phasing.data.products.find((p) => p.product === brand) : undefined;
  const skip =
    session.phasing.state === "ok" ? session.phasing.data.skips?.find((s) => s.product === brand)?.reason : undefined;
  const scenario = bundle?.scenario.state === "ok" ? bundle.scenario.data : null;
  const overrides = bundle?.overrides.state === "ok" ? bundle.overrides.data : [];
  const cover: Cover = handover || !scenario ? "model" : ctx.cover;
  const rows = phasing ? splitRows({ phasing, scenario, cover, plan, overrides }) : [];
  return { phasing, skip, scenario, rows, cover, overrides, range: rangeLabel(rows.map((r) => r.month)) };
}

/**
 * "Change a month's forecast": a side sheet beside the dimmed page (on a phone, in its place). One
 * Units field with its share of the year beside it, one Note and one Save. A change in units is
 * saved as the month's share of the year, so the other months shift and the year total stays.
 */
export function MonthSheet({
  ctx,
  row,
  rows,
  total,
  onMonth,
  onClose,
}: {
  ctx: Ctx;
  row: SplitRow;
  rows: SplitRow[];
  /** The year total the month is a share of. */
  total: number;
  onMonth: (m: string) => void;
  onClose: () => void;
}) {
  const [status, setStatus] = useState("");
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => title.current?.focus(), []);
  return (
    <aside className="flex min-w-0 flex-col gap-3 rounded-lg bg-panel p-4" aria-labelledby="sheet-title" data-testid="cell-panel">
      <div className="flex items-start justify-between gap-2">
        <div>
          <p className="text-small text-muted-ink" data-testid="sheet-brand">
            {brandName(ctx.brand)}
          </p>
          <h2 id="sheet-title" ref={title} tabIndex={-1} className="text-title font-semibold outline-none">
            {"Change a month's forecast"}
          </h2>
        </div>
        <button type="button" aria-label="Close" onClick={onClose} className="-mr-2 inline-flex size-11 flex-none items-center justify-center text-display leading-none text-ink">
          <span aria-hidden>×</span>
        </button>
      </div>
      <label className="flex flex-col gap-1 text-small">
        Month
        <select
          value={row.month}
          onChange={(e) => {
            setStatus("");
            onMonth(e.target.value);
          }}
          data-testid="cell-month"
          className="field-box w-[170px] max-w-full"
        >
          {rows.map((r) => (
            <option key={r.month} value={r.month}>
              {monthLabel(r.month)}
            </option>
          ))}
        </select>
      </label>
      <MonthBody key={`${row.month}|${Math.round(row.units)}`} ctx={ctx} row={row} rows={rows} total={total} status={status} setStatus={setStatus} />
    </aside>
  );
}

function MonthBody({
  ctx,
  row,
  rows,
  total,
  status,
  setStatus,
}: {
  ctx: Ctx;
  row: SplitRow;
  rows: SplitRow[];
  total: number;
  status: string;
  setStatus: (s: string) => void;
}) {
  const [value, setValue] = useState(number(row.units));
  const [note, setNote] = useState("");
  const [problem, setProblem] = useState("");
  const [saving, setSaving] = useState(false);
  const changes = ctx.bundle?.changes.state === "ok" ? ctx.bundle.changes.data.filter((c) => c.product === ctx.brand && c.month === row.month) : [];
  const overrides: Override[] = ctx.bundle?.overrides.state === "ok" ? ctx.bundle.overrides.data.filter((o) => o.month === row.month) : [];
  const notes: Note[] = ctx.bundle?.notes.state === "ok" ? ctx.bundle.notes.data.filter((n) => n.month === row.month) : [];
  const hasOverride = rows.some((r) => r.overridden);
  const readOnly = ctx.readOnly;
  const parsed = parseUnits(value);
  const changed = parsed !== null && Math.round(parsed) !== Math.round(row.units);
  const canSave = !readOnly && !saving && (changed || note.trim() !== "" || (value.trim() !== "" && parsed === null));

  async function save() {
    setStatus("");
    if (parsed === null || parsed > total) {
      setProblem(`Enter units from 0 to ${number(total)}.`);
      return;
    }
    if (changed && !note.trim()) {
      setProblem("Add a note on why this month changes.");
      return;
    }
    setProblem("");
    setSaving(true);
    try {
      const res = changed
        ? await ctx.engine.post<Override>("/overrides", { by: "Alex", month: row.month, product: ctx.brand, reason: note.trim(), share: (parsed / total) * 100 })
        : await ctx.engine.post<Note>("/notes", { by: "Alex", month: row.month, product: ctx.brand, text: note.trim() });
      if (res.state === "ok") {
        setNote("");
        setStatus("Saved.");
        await ctx.reloadBrand();
      } else
        setStatus(
          res.state === "pending" ? "Saving is pending in the engine."
          : res.state === "readonly" ? "Saved data is read only."
          : res.state === "error" || res.state === "unavailable" ? plainDetail(res.detail.startsWith("body.") ? "" : res.detail, "The change was not saved.")
          : "The change was not saved.",
        );
    } finally {
      setSaving(false);
    }
  }
  async function remove(id: string) {
    const r = await ctx.engine.raw("DELETE", `/overrides/${id}`);
    setStatus(r.status < 300 ? "Change removed." : "The change was not removed.");
    await ctx.reloadBrand();
  }
  const history = changes.length + overrides.length + notes.length > 0;
  return (
    <>
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <div className="flex flex-col gap-1 text-small">
          <label htmlFor={`units-${row.month}`}>Units</label>
          <span className="flex flex-wrap items-center gap-3">
            <input
              id={`units-${row.month}`}
              inputMode="numeric"
              value={value}
              disabled={readOnly}
              onChange={(e) => {
                setValue(e.target.value);
                setProblem("");
              }}
              aria-invalid={problem ? true : undefined}
              className="field-box w-[170px] max-w-full"
            />
            <span className="text-small text-muted-ink" data-testid="share-of-year">
              {shareOfYear(parsed, total)}
            </span>
          </span>
        </div>
        <p className="text-small text-muted-ink">Other months shift so the year total stays the same.</p>
        {!readOnly && (
          <>
            <label className="flex flex-col gap-1 text-small">
              Note
              <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} className="field-box" />
            </label>
            {problem && (
              <p role="alert" className="text-small text-destructive" data-testid="override-hint">
                {problem}
              </p>
            )}
            <div className="flex flex-col gap-2 desk:flex-row">
              <Btn type="submit" variant="pri" disabled={!canSave}>
                Save
              </Btn>
            </div>
          </>
        )}
      </form>
      <p role="status" aria-live="polite" className={status ? "text-small text-ink" : "sr-only"}>
        {status}
      </p>
      {history && (
        <>
          <h2 className="text-title font-semibold">History</h2>
          <ul className="flex flex-col gap-1 text-small text-muted-ink" data-testid="history">
            {changes.map((c, i) => {
              const h = historyLine(c, ctx.session.asOf, hasOverride);
              return (
                <li key={`c${i}`}>
                  {h.label}: {h.before} → <b className="font-semibold text-ink">{h.now}</b> of the year
                </li>
              );
            })}
            {overrides.map((o) => (
              <li key={o.id} className="flex flex-wrap items-center gap-x-2">
                <span>
                  Changed to <b className="font-semibold text-ink">{o.share != null ? `${o.share.toFixed(1)}%` : `${number(o.units)} units`}</b>
                  {o.share != null ? " of the year" : ""}: {o.reason} ({o.by})
                </span>
                {!readOnly && (
                  <button type="button" className="min-h-11 text-ink underline" onClick={() => remove(o.id)}>
                    Remove
                  </button>
                )}
              </li>
            ))}
            {notes.map((n, i) => (
              <li key={n.id ?? `n${i}`}>
                Note: <span className="text-ink">{n.text}</span> ({n.by})
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}
