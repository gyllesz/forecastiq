"use client";
import { useEffect, useState } from "react";
import type { Ctx } from "../app";
import { BrandPicker, Btn, CopyFallback, Pending, useCopy } from "../kit";
import { NoForecast } from "../notices";
import { usePlan } from "./plan";
import { useFacts } from "./snapshot";
import type { Submission } from "@/lib/contract";
import { addMonths, monthLabel, monthLong, monthShort, number } from "@/lib/format";
import { expectsRefill, financeChange, forecastOpening, reportHeadline, reportHeadlineNote, reportSummary, toTsv } from "@/lib/simple";
import { eventTable, factorEffects, factorSummary, productMonthTable } from "@/lib/events";
import { brandName } from "@/lib/names";
import { isWorkbookDataset } from "@/lib/session";
import { loadLastYear, monthlyActuals, outlook, outlookTable, yearFromActuals } from "@/lib/outlook";

export function ReportStep({ ctx }: { ctx: Ctx }) {
  const { session, brand } = ctx;
  const facts = useFacts(ctx);
  const { phasing, plan, total } = usePlan(ctx);
  const price = ctx.price;
  const [submitting, setSubmitting] = useState(false);
  const [status, setStatus] = useState("");
  const { copy, status: copyStatus, fallback } = useCopy();
  const miss = session.latestMiss[brand];
  const actuals = monthlyActuals(session.run.backtest ?? [], brand, miss?.state === "ok" && miss.data.month === session.asOf ? { month: miss.data.month, orders: miss.data.actual_orders } : null);
  const prevYear = String(Number(session.asOf.slice(0, 4)) - 1);
  // Last year from the monthly actuals when the run holds all twelve months, else from the weekly orders.
  const fromMonths = yearFromActuals(actuals, prevYear);
  const lastKey = `${brand}|${session.asOf}`;
  const [last, setLast] = useState<{ key: string; units: number | null } | null>(null);
  const weekly = fromMonths === null && isWorkbookDataset(session.dataset);
  useEffect(() => {
    if (!weekly) return;
    const ctrl = new AbortController();
    loadLastYear(ctx.engine, brand, session.asOf, ctrl.signal)
      .then((units) => !ctrl.signal.aborted && setLast({ key: lastKey, units }))
      .catch(() => !ctrl.signal.aborted && setLast({ key: lastKey, units: null }));
    return () => ctrl.abort();
  }, [ctx.engine, brand, session.asOf, lastKey, weekly]);
  if (!ctx.bundle)
    return (
      <>
        <BrandPicker ctx={ctx} />
        <div className="h-72 animate-pulse rounded-lg bg-panel" />
      </>
    );
  const hasFacts = !!facts;
  const refill = facts ? expectsRefill(facts) : false;
  const template = [facts ? reportSummary({ facts, expectRefill: refill }) : "", factorSummary(plan, ctx.events)].filter(Boolean).join(" ");
  const revenue = price === null ? null : total * price;
  const note = reportHeadlineNote(price !== null, factorEffects(plan, ctx.events));
  const planned = phasing ? eventTable(plan, price) : null;
  const byProduct = phasing ? productMonthTable(plan, ctx.mix) : null;
  const out = phasing ? outlook({ asOf: session.asOf, actuals, plan, lastYear: fromMonths ?? (last?.key === lastKey ? last.units : null) }) : null;
  const outTable = out ? outlookTable(out, price) : null;
  const table = planned && byProduct && outTable ? { head: planned.head, body: [...planned.body, [], byProduct.head, ...byProduct.body, [], outTable.head, ...outTable.body] } : planned;
  const next = plan[0];
  const mine = session.submissions.state === "ok" ? session.submissions.data.filter((s) => s.run_id === session.run.id) : [];
  const submitted: Submission | undefined = mine.at(-1);
  const month = monthLong(session.asOf).split(" ")[0];
  const year = session.asOf.slice(0, 4);
  const unitsText = (v: number | null | undefined) => (v === null || v === undefined ? "n/a" : `${number(v)} units`);

  async function submit() {
    setSubmitting(true);
    setStatus("");
    try {
      // The version records Alex's factors with it, so its numbers are the ones on screen.
      const body = ctx.runFactors.length ? { by: "Alex", factors: ctx.runFactors } : { by: "Alex" };
      const res = await ctx.engine.post<Submission>(`/runs/${session.run.id}/submit`, body);
      if (res.state === "ok") await ctx.reloadBrand();
      else setStatus(res.state === "readonly" ? "Saved data is read only." : "The submission did not save.");
    } finally {
      setSubmitting(false);
    }
  }
  return (
    // One reading column, centred on wide screens like Upload; the brand picker moves with it.
    <div className="flex w-full flex-col gap-3 desk:mx-auto desk:max-w-report desk:gap-4" data-testid="report-step">
      <BrandPicker ctx={ctx} />
      <NoForecast ctx={ctx} />
      <section className="flex flex-col gap-3 rounded-lg bg-panel p-3.5" aria-label={`${brandName(brand)} report`}>
        {phasing && (
          <div className="mb-2 flex flex-col gap-0.5">
            <p className="say" data-testid="report-headline">
              {reportHeadline(total, revenue)}
            </p>
            {(note.price || note.factors) && (
              <p className="text-small text-muted-ink" data-testid="report-headline-note">
                {note.price}
                {note.price && note.factors ? " " : ""}
                {note.factors && <span className="text-factor">{note.factors}</span>}
              </p>
            )}
          </div>
        )}
        <h2 className="heading">{monthLong(session.asOf)} summary</h2>
        {hasFacts ? (
          <p className="max-w-[68ch] text-lead leading-[1.55]" data-testid="report-summary">
            {template}
          </p>
        ) : (
          <Pending title="Summary not available">
            The engine did not return {month} for {brandName(brand)}.
          </Pending>
        )}
        <div className="mt-2 grid gap-5 border-t border-rule pt-5 desk:grid-cols-2 desk:gap-0">
          <div className="flex flex-col gap-1.5 desk:pr-8" data-testid="for-finance">
            <h2 className="heading">For finance</h2>
            {out ? (
              <dl className="kv" data-testid="report-table">
                <dt>{Number(year) - 1} total</dt>
                <dd data-testid="outlook-last-year">{unitsText(out.lastYear)}</dd>
                <dt>
                  {year} so far, {monthShort(`${year}-01`)} to {monthShort(session.asOf)}
                </dt>
                <dd data-testid="outlook-so-far">{unitsText(out.soFar)}</dd>
                {!session.asOf.endsWith("-12") && (
                  <>
                    <dt>
                      Rest of {year}, {monthShort(addMonths(session.asOf, 1))} to Dec
                    </dt>
                    <dd data-testid="outlook-rest">{unitsText(out.rest)}</dd>
                  </>
                )}
                <dt>{year} expected</dt>
                <dd data-testid="outlook-expected">{unitsText(out.full)}</dd>
                <dt>Change on {Number(year) - 1}</dt>
                <dd data-testid="outlook-change">{financeChange(out.full, out.lastYear)}</dd>
              </dl>
            ) : (
              <p className="text-small text-muted-ink">No forecast for this brand yet.</p>
            )}
          </div>
          <div className="flex flex-col gap-1.5 desk:border-l desk:border-rule desk:pl-8" data-testid="for-supply">
            <h2 className="heading">For supply</h2>
            <dl className="kv">
              <dt>{monthLabel(session.asOf)} actual</dt>
              <dd>{unitsText(facts?.orders)}</dd>
              {next && (
                <>
                  <dt>{monthLabel(next.month)} forecast</dt>
                  <dd>
                    {unitsText(next.units)}
                    {refill && (
                      <span className="block text-small text-look" data-testid="refill-note">
                        likely high, refill after stock run-down
                      </span>
                    )}
                  </dd>
                  {next.low !== null && next.high !== null && (
                    <>
                      <dt>{monthLabel(next.month)} likely range</dt>
                      <dd>
                        {number(next.low)}–{number(next.high)} units
                      </dd>
                    </>
                  )}
                </>
              )}
            </dl>
          </div>
        </div>
        <div className="mt-2 flex flex-col gap-2 desk:flex-row desk:flex-wrap">
          <Btn variant="pri" onClick={() => table && copy(`${forecastOpening(session.asOf, brandName(brand))}\n\n${template}\n\n${toTsv(table)}`, "Report")} disabled={!table} data-testid="copy-excel">
            Copy for Excel
          </Btn>
          <Btn
            onClick={() => void submit()}
            disabled={ctx.readOnly || !!submitted || submitting}
            data-testid="submit"
          >
            {submitted ? "Submitted" : "Save as submitted version"}
          </Btn>
        </div>
        <p className="text-small text-muted-ink" data-testid="excel-note">
          The Excel copy includes units by month and product, split by the same shares as Plan.
        </p>
        {submitted && (
          <p className="text-small text-muted-ink" data-testid="submitted-note">
            Submitted at {new Date(submitted.submitted_at).toLocaleString("en-AU")}.
          </p>
        )}
        <CopyFallback fallback={fallback} status={copyStatus} />
        <p role="status" aria-live="polite" className={status ? "text-small text-ink" : "sr-only"}>
          {status}
        </p>
      </section>
    </div>
  );
}
