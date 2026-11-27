"use client";
import { useEffect, useState } from "react";
import type { Ctx } from "./app";
import { Btn, Panel } from "./kit";
import { monthLabel, number } from "@/lib/format";
import { lowerFirst, type PlanRow } from "@/lib/simple";
import {
  paybackSentence,
  factorSentence,
  isFutureMonth,
  parseImpact,
  PAYBACK_CHOICES,
  removedStatus,
  signedPercent,
  switchLabel,
  type AnalystEvent,
  type EventRow,
} from "@/lib/events";
import { cn } from "@/lib/utils";

const over = (n: number) => (n === 1 ? "the next month" : `the next ${n} months`);
/** How long Undo stays after a factor is removed. */
const UNDO_MS = 8000;

export function ExternalFactors({ ctx, rows, base }: { ctx: Ctx; rows: EventRow[]; /** The plan before any factor. */ base: PlanRow[] }) {
  const futureRows = rows.filter((r) => isFutureMonth(r.month, ctx.session.asOf));
  const [adding, setAdding] = useState(false);
  const [month, setMonth] = useState(futureRows[0]?.month ?? "");
  const [name, setName] = useState("");
  const [impact, setImpact] = useState("");
  const [reason, setReason] = useState("");
  const [payback, setPayback] = useState(1);
  const [status, setStatus] = useState("");
  // A removed factor can come back for a few seconds; its line takes the card's place.
  const [removed, setRemoved] = useState<{ event: AnalystEvent; at: number } | null>(null);
  useEffect(() => {
    if (!removed) return;
    const id = setTimeout(() => setRemoved(null), UNDO_MS);
    return () => clearTimeout(id);
  }, [removed]);
  const percent = parseImpact(impact);
  const selected = futureRows.find((r) => r.month === month) ?? futureRows[0];
  const existing = ctx.events.filter((e) => futureRows.some((r) => r.month === e.month));
  const valid = !!selected && !!name.trim() && !!reason.trim() && percent !== null;

  function add() {
    if (!valid || percent === null || !selected || !isFutureMonth(selected.month, ctx.session.asOf)) return;
    const saved = ctx.setEvents([...ctx.events, { id: crypto.randomUUID(), month: selected.month, name: name.trim(), percent, reason: reason.trim(), enabled: true, payback }]);
    setStatus(saved ? "Factor added." : "Factor added for this session. Browser storage is unavailable.");
    setName("");
    setImpact("");
    setReason("");
    setAdding(false);
  }

  function remove(event: AnalystEvent) {
    const at = ctx.events.findIndex((e) => e.id === event.id);
    ctx.setEvents(ctx.events.filter((e) => e.id !== event.id));
    setRemoved({ event, at });
    setStatus("");
  }

  function undo() {
    if (!removed) return;
    const next = [...ctx.events];
    next.splice(Math.min(removed.at, next.length), 0, removed.event);
    ctx.setEvents(next);
    setRemoved(null);
  }

  if (!futureRows.length)
    return (
      <Panel id="external-factors" title="External factors" testId="external-factors">
        <p className="text-small text-muted-ink">This forecast has no future months to add a factor to.</p>
      </Panel>
    );

  const after = selected && percent !== null ? Math.max(0, selected.originalUnits * (1 + percent / 100)) : null;
  const undoLine = removed && (
    <p role="status" className="flex min-h-11 items-center gap-2 rounded-md bg-sub px-3 text-small text-ink" data-testid="factor-removed" key="removed">
      {removedStatus(removed.event)}
      <button type="button" className="min-h-11 underline" onClick={undo}>
        Undo
      </button>
    </p>
  );
  const cards = existing.map((event) => (
    <div key={event.id} className="flex flex-col gap-1 rounded-md bg-factor-bg px-3 py-2.5 text-small" data-testid="event-card">
      <div className="flex items-center justify-between gap-2">
        <span className="min-w-0 text-lead font-bold break-words text-factor" data-testid="factor-title">
          {event.name}, {signedPercent(event.percent)}
        </span>
        <button
          type="button"
          role="switch"
          aria-checked={event.enabled}
          aria-label={switchLabel(event)}
          className="inline-flex min-h-11 flex-none items-center"
          onClick={() => ctx.setEvents(ctx.events.map((e) => (e.id === event.id ? { ...e, enabled: !e.enabled } : e)))}
        >
          <span aria-hidden className={cn("relative inline-block h-5 w-9 rounded-full", event.enabled ? "bg-factor" : "bg-rule")}>
            <span className={cn("absolute top-0.5 size-4 rounded-full bg-bg", event.enabled ? "right-0.5" : "left-0.5")} />
          </span>
        </button>
      </div>
      <p className="text-ink">{factorSentence(event, base)}</p>
      <p className="break-words text-muted-ink">{event.reason}</p>
      <button type="button" className="min-h-11 self-start text-ink underline" aria-label={`Remove ${lowerFirst(event.name)}`} onClick={() => remove(event)}>
        Remove
      </button>
    </div>
  ));
  // The Undo line stands where the removed card stood.
  const list = [...cards];
  if (undoLine) {
    const before = ctx.events.slice(0, removed!.at).filter((e) => existing.includes(e)).length;
    list.splice(before, 0, undoLine);
  }

  return (
    <Panel id="external-factors" title="External factors" testId="external-factors">
      {list.length > 0 && <div className="flex flex-col gap-2">{list}</div>}
      {adding ? (
        <form
          className="flex flex-col gap-2.5"
          onSubmit={(e) => {
            e.preventDefault();
            add();
          }}
        >
          <label className="flex flex-col gap-1 text-small">
            Forecast month
            <select aria-label="Forecast month" className="field-box" value={selected?.month ?? ""} onChange={(e) => setMonth(e.target.value)}>
              {futureRows.map((r) => (
                <option key={r.month} value={r.month}>
                  {monthLabel(r.month)}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-small">
            External factor
            <input className="field-box" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. End of financial year" maxLength={100} required />
          </label>
          <label className="flex flex-col gap-1 text-small">
            Expected change in orders (%)
            <input className="field-box" type="number" min={-100} max={1000} step="any" value={impact} onChange={(e) => setImpact(e.target.value)} placeholder="e.g. 10 or -15" required />
          </label>
          <label className="flex flex-col gap-1 text-small">
            Wholesalers order it back over
            <select aria-label="Wholesalers order it back over" className="field-box" value={payback} onChange={(e) => setPayback(Number(e.target.value))} data-testid="payback-select">
              {PAYBACK_CHOICES.map((n) => (
                <option key={n} value={n}>
                  {over(n)}
                </option>
              ))}
            </select>
          </label>
          {selected && after !== null && (
            <p className="text-small text-factor" data-testid="factor-preview">
              {monthLabel(selected.month)}: {number(selected.originalUnits)} to {number(after)} units. {paybackSentence(payback, percent!, after - selected.originalUnits)}
            </p>
          )}
          <label className="flex flex-col gap-1 text-small">
            Note
            <textarea className="field-box" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="What supports your estimate?" maxLength={300} rows={2} required />
          </label>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <Btn type="submit" disabled={!valid}>
              Add factor
            </Btn>
            <button type="button" className="min-h-11 text-small text-ink underline" onClick={() => setAdding(false)}>
              Cancel
            </button>
          </div>
        </form>
      ) : (
        <Btn onClick={() => setAdding(true)} data-testid="add-factor">
          Add a factor
        </Btn>
      )}
      <p role="status" className="sr-only">
        {status}
      </p>
    </Panel>
  );
}
