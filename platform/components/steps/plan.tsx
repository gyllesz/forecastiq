"use client";
import { useEffect, useRef, useState } from "react";
import type { Ctx } from "../app";
import { AssumptionInput, BrandPicker, Btn, Panel, Pending, ScrollTable } from "../kit";
import { NoForecast } from "../notices";
import { MonthSheet, useSplit } from "./split";
import type { BacktestRow } from "@/lib/contract";
import { monthLabel, monthShort, number } from "@/lib/format";
import { NO_STOCK } from "@/lib/rules";
import { productSplit, type ProductRow } from "@/lib/mix";
import { trendGuard } from "@/lib/guard";
import { howWorkedOut, planRows, restockSentence } from "@/lib/simple";
import { applyEvents, changedNote, factorMark, type EventRow } from "@/lib/events";
import { productName } from "@/lib/names";
import { cn } from "@/lib/utils";
import type { SplitRow } from "@/lib/monthly";
import { ExternalFactors } from "../external-factors";

/** Plan rows for the served model, at the entered price, with Alex's factors. Shared with Report. */
export function usePlan(ctx: Ctx) {
  const split = useSplit(ctx, true);
  const { phasing, rows } = split;
  const forecast = ctx.session.run.forecast ?? [];
  const guard = phasing ? trendGuard(forecast, ctx.brand, phasing.model) : null;
  const basePlan = phasing
    ? planRows({ rows, forecast, model: guard?.tripped ? "rolling_mean" : phasing.model, product: ctx.brand, price: ctx.price })
    : [];
  const plan = applyEvents(basePlan, ctx.events, ctx.price, ctx.session.asOf);
  const hasEvents = plan.some((r) => r.events.length > 0);
  const originalTotal = basePlan.reduce((n, r) => n + r.units, 0);
  const total = plan.reduce((n, r) => n + r.units, 0);
  return { ...split, basePlan, plan, total, originalTotal, hasEvents, guard };
}

/** The months the served method was tested on, from the run itself: "Jan to Jun 2025". */
export function testedSpan(backtest: BacktestRow[], product: string, model: string) {
  const months = [...new Set(backtest.filter((r) => r.product === product && r.model === model).map((r) => r.date.slice(0, 7)))].sort();
  if (!months.length) return "";
  const a = months[0];
  const b = months.at(-1)!;
  if (a === b) return monthLabel(a);
  return a.slice(0, 4) === b.slice(0, 4) ? `${monthShort(a)} to ${monthLabel(b)}` : `${monthLabel(a)} to ${monthLabel(b)}`;
}

/** Safe for an element id: "Brand A" becomes "Brand-A". */
export const idPart = (s: string) => s.replace(/[^A-Za-z0-9_-]+/g, "-");

export function PlanStep({ ctx }: { ctx: Ctx }) {
  const { session, prefs, setPrefs } = ctx;
  const { phasing, skip, rows, basePlan, plan, total, guard } = usePlan(ctx);
  const [month, setMonth] = useState<string | null>(null);
  // What opened the sheet gets focus back when it closes.
  const returnTo = useRef<string | null>(null);
  const open = (m: string, from: string) => {
    returnTo.current = from;
    setMonth(m);
    window.scrollTo({ top: 0 });
  };
  const close = () => setMonth(null);
  useEffect(() => {
    if (month !== null || !returnTo.current) return;
    document.querySelector<HTMLElement>(`[data-testid="${returnTo.current}"]`)?.focus();
    returnTo.current = null;
  }, [month]);
  useEffect(() => {
    if (month === null) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setMonth(null);
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [month]);

  if (!ctx.bundle)
    return (
      <>
        <BrandPicker ctx={ctx} />
        <div className="h-72 animate-pulse rounded-lg bg-panel" />
      </>
    );
  if (!phasing)
    return (
      <>
        <BrandPicker ctx={ctx} />
        <NoForecast ctx={ctx} />
        {ctx.forecast && (
          <Panel id="plan" label="Plan">
            <Pending title="No 12-month plan for this brand">
              {skip ? "Not enough recent orders for a 12-month plan." : session.phasing.state === "pending" ? "The engine has not returned a plan." : "The engine returned no forecast for this brand."}
            </Pending>
          </Panel>
        )}
      </>
    );

  // Shares are of the year total the split was made from (ctx.plan), as the engine computes them.
  const table = <PlanTable plan={plan} rows={rows} baseTotal={ctx.plan} price={ctx.price} onOpen={open} />;
  const row = month ? rows.find((r) => r.month === month) : undefined;
  if (row)
    return (
      <div className="grid items-start gap-3 cols-sheet desk:gap-4">
        {/* The page behind the sheet, dimmed and out of reach; a phone shows the sheet alone. */}
        <section className="flex min-w-0 flex-col gap-3 rounded-lg bg-panel p-3.5 opacity-35 max-[599px]:hidden" aria-hidden inert>
          <BrandPicker ctx={ctx} />
          {table}
        </section>
        <MonthSheet ctx={ctx} row={row} rows={rows} total={ctx.plan} onMonth={setMonth} onClose={close} />
      </div>
    );

  const how = howWorkedOut(phasing, testedSpan(session.run.backtest ?? [], ctx.brand, phasing.model), !!guard?.tripped);
  const restock = restockSentence(rows) ?? (ctx.channel ? "This what-if is not available for this brand." : NO_STOCK);
  return (
    <>
      {/* The brand and Plan's main action on one row; the button's right edge meets the month table's. */}
      <div className="grid gap-3 cols-plan desk:gap-4">
        <div className="flex flex-col gap-2 desk:flex-row desk:items-center desk:justify-between">
          <BrandPicker ctx={ctx} />
          <Btn variant="pri" onClick={() => open(rows[0].month, "change-month")} data-testid="change-month">
            {"Change a month's forecast"}
          </Btn>
        </div>
      </div>
      <NoForecast ctx={ctx} />
      <div className="grid items-start gap-3 cols-plan desk:gap-4">
        <div className="flex min-w-0 flex-col gap-3 desk:gap-4">
          <Panel id="plan" label="Forecast by month" testId="plan-panel">
            {guard?.tripped && (
              <p className="rounded-md bg-look-bg p-2.5 text-small" data-testid="trend-guard">
                {guard.reason}
              </p>
            )}
            {table}
          </Panel>
          <Products rows={productSplit(ctx.mix, total, prefs.prices)} onPrice={(sku, v) => setPrefs({ prices: { ...prefs.prices, [sku]: v } })} />
        </div>
        <div className="flex min-w-0 flex-col gap-3 desk:gap-4">
          <ExternalFactors key={`${session.run.id}|${ctx.brand}`} ctx={ctx} rows={plan} base={basePlan} />
          <section className="rounded-lg bg-panel px-3.5 pt-0.5 pb-0.5" aria-label="How was this worked out?" data-testid="how">
            <details>
              <summary className="min-h-11 pt-2.75 text-lead font-semibold">How was this worked out?</summary>
              <div className="flex flex-col gap-2.5 pt-1 pb-3 text-lead leading-normal">
                {how.accuracy && (
                  <p>
                    {how.accuracy.before}
                    <strong className="font-bold">{how.accuracy.figure}</strong>
                    {how.accuracy.after}
                  </p>
                )}
                <p>{how.how}</p>
                <p>{restock}</p>
              </div>
            </details>
          </section>
        </div>
      </div>
    </>
  );
}

function PlanTable({
  plan,
  rows,
  baseTotal,
  price,
  onOpen,
}: {
  plan: EventRow[];
  rows: SplitRow[];
  baseTotal: number;
  price: number | null;
  onOpen: (month: string, from: string) => void;
}) {
  const units = plan.reduce((n, r) => n + r.units, 0);
  const engineShare = new Map(rows.map((r) => [r.month, r.engineShare]));
  return (
    <ScrollTable label="Forecast by month">
      <table className="tbl" data-testid="plan-table">
        <thead>
          <tr>
            <th scope="col">Month</th>
            <th scope="col">Forecast, units</th>
            <th scope="col">
              {/* "80% likely" on hover at desktop; a phone has no hover, so no tooltip underline there. */}
              <abbr title="80% likely" className="no-underline desk:cursor-help desk:underline desk:decoration-muted-ink desk:decoration-dotted desk:underline-offset-3">
                Likely range, units
              </abbr>
            </th>
          </tr>
        </thead>
        <tbody>
          {plan.map((r) => {
            const mark = factorMark(r);
            const from = engineShare.get(r.month);
            return (
              <tr key={r.month} className="cursor-pointer hover:bg-sub" onClick={() => onOpen(r.month, `cell-${r.month}`)}>
                <td>{monthLabel(r.month)}</td>
                <td className="relative py-0!">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onOpen(r.month, `cell-${r.month}`);
                    }}
                    data-testid={`cell-${r.month}`}
                    aria-label={`${monthLabel(r.month)}: ${number(r.units)} units, change this month's forecast`}
                    className={cn(
                      "min-h-11 underline decoration-dotted underline-offset-4",
                      mark ? "text-factor decoration-factor" : "decoration-muted-ink",
                    )}
                  >
                    {number(r.units)}
                  </button>
                  {mark && (
                    <span className="absolute top-1/2 left-full ml-1.5 -translate-y-1/2 text-small whitespace-nowrap text-factor" title={mark.title} data-testid={`mark-${r.month}`}>
                      {mark.text}
                    </span>
                  )}
                  {r.overridden && from != null && (
                    <small className="block pb-1.5 text-small font-normal text-muted-ink" data-testid={`changed-${r.month}`}>
                      {changedNote((from / 100) * baseTotal)}
                    </small>
                  )}
                </td>
                <td data-testid={`range-${r.month}`}>{r.low === null || r.high === null ? "n/a" : `${number(r.low)}–${number(r.high)}`}</td>
              </tr>
            );
          })}
          <tr className="total">
            <td>Year</td>
            <td>
              <span data-testid="plan-year">{number(units)}</span>
              {price !== null && (
                <small className="block text-small font-normal text-muted-ink" data-testid="plan-year-revenue">
                  A${number(units * price)}
                </small>
              )}
            </td>
            <td aria-hidden />
          </tr>
        </tbody>
      </table>
    </ScrollTable>
  );
}

/** The 12 months split by each product's share of recent orders, with a price per product. */
function Products({ rows, onPrice }: { rows: ProductRow[]; onPrice: (sku: string, v: number) => void }) {
  const revenue = rows.reduce((n, r) => n + (r.revenue ?? 0), 0);
  const priced = rows.every((r) => r.revenue !== null);
  const share = (r: ProductRow) => `${Math.round(r.share * 100)}%`;
  return (
    <Panel id="products" title="By product" testId="products">
      <ScrollTable label="Next 12 months by product">
        <table className="tbl">
          <thead>
            <tr>
              <th scope="col">Product</th>
              <th scope="col" className="max-[599px]:hidden">
                Share, %
              </th>
              <th scope="col">Units</th>
              <th scope="col">Price, A$</th>
              {priced && (
                <th scope="col" className="max-[599px]:hidden">
                  Revenue, A$
                </th>
              )}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.sku} data-testid={`product-${idPart(r.sku)}`}>
                <td className="whitespace-normal">
                  {productName(r.name)}
                  <small className="block text-small text-muted-ink min-[600px]:hidden">{share(r)} of units</small>
                </td>
                <td className="max-[599px]:hidden">{share(r)}</td>
                <td>{number(Math.round(r.units))}</td>
                <td className="py-1!">
                  <AssumptionInput
                    id={`price-${idPart(r.sku)}`}
                    label={`Price per unit for ${productName(r.name)}, Australian dollars`}
                    value={r.price}
                    className="ml-auto w-22 desk:w-30"
                    placeholder="A$ per unit"
                    onCommit={(v) => onPrice(r.sku, v)}
                  />
                </td>
                {priced && <td className="max-[599px]:hidden">{number(Math.round(r.revenue ?? 0))}</td>}
              </tr>
            ))}
            <tr className="total">
              <td>Total</td>
              <td className="max-[599px]:hidden">100%</td>
              <td>{number(Math.round(rows.reduce((n, r) => n + r.units, 0)))}</td>
              <td aria-hidden />
              {priced && <td className="max-[599px]:hidden">{number(Math.round(revenue))}</td>}
            </tr>
          </tbody>
        </table>
      </ScrollTable>
    </Panel>
  );
}
