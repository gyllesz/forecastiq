"use client";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import type { Ctx } from "../app";
import { BrandPicker, Keys, Panel, Pending, Say } from "../kit";
import { NoForecast } from "../notices";
import { chartNumber, MONTH_NAMES, monthIndex, monthLabel, monthLong, monthShort, number } from "@/lib/format";

const monthName = (month: string) => MONTH_NAMES[monthIndex(month)];
import { channelYear, usualDoh } from "@/lib/monthly";
import type { Miss } from "@/lib/contract";
import type { Res } from "@/lib/engine";
import type { MonthlySession } from "@/lib/session";
import { cn } from "@/lib/utils";
import { brandFacts, demandCheck, factsFromActuals, FLAG, snapshotSentence, VERDICT_LABEL, type BrandFacts, type DemandItem } from "@/lib/simple";
import { brandName } from "@/lib/names";
import { useState } from "react";

export function useChannel(ctx: Ctx) {
  const { session, bundle, brand } = ctx;
  const arrivedMonths =
    session.arrived.state === "ok"
      ? [...new Set(session.arrived.data.filter((r) => r.product === brand).map((r) => r.month))]
      : [];
  const months = channelYear({
    asOf: session.asOf,
    product: brand,
    miss: bundle?.miss ?? {},
    backtest: session.run.backtest ?? [],
    arrivedMonths: session.previousRunId ? arrivedMonths : [],
  });
  return { months, usual: usualDoh(months), arrivedMonths };
}

/** Orders per month from the run itself, for files the engine gives no monthly breakdown for. */
function actuals(session: MonthlySession, product: string) {
  const out: Record<string, number> = {};
  for (const r of session.run.backtest ?? []) if (r.product === product) out[r.date.slice(0, 7)] = r.actual;
  return out;
}

/** A brand's facts for the as-of month, "usual" being the three months before. */
function factsFor(session: MonthlySession, product: string, misses: Record<string, Res<Miss> | undefined>) {
  return brandFacts(product, session.asOf, misses) ?? factsFromActuals(product, session.asOf, actuals(session, product));
}

export function useFacts(ctx: Ctx): BrandFacts | null {
  const { session, bundle, brand } = ctx;
  return factsFor(session, brand, { ...(bundle?.miss ?? {}), ...(session.recentMiss[brand] ?? {}) });
}

export function SnapshotStep({ ctx }: { ctx: Ctx }) {
  const { session } = ctx;
  const facts = useFacts(ctx);
  const all = session.dataset.products
    .map((p) => factsFor(session, p, session.recentMiss[p] ?? {}))
    .filter((f): f is BrandFacts => f !== null);
  const items = demandCheck(all, ctx.brand);
  return (
    <>
      {ctx.notes.length > 0 && (
        <p role="note" data-testid="upload-notes" className="rounded-md bg-panel p-3 text-small">
          {ctx.notes.join(" ")}
        </p>
      )}
      <NoForecast ctx={ctx} />
      <div className="grid items-start gap-3 cols-snapshot desk:gap-4">
        <Panel id="attention" title={`All brands in ${monthName(session.asOf)}`}>
          {items.length ? (
            <ul className="flex flex-col gap-0.5 desk:gap-1" data-testid="attention">
              {items.map((item) => (
                <Verdict key={item.kind} item={item} current={ctx.brand} onBrand={ctx.chooseBrand} />
              ))}
            </ul>
          ) : (
            <p className="text-small text-muted-ink">No orders this month.</p>
          )}
          <p className="text-small text-muted-ink" data-testid="flag-note">
            Flagged when orders and pharmacy sales differ by more than {FLAG}%.
          </p>
        </Panel>
        <Panel id="snapshot" label={`${brandName(ctx.brand)}, ${monthLong(session.asOf)}`}>
          <BrandPicker ctx={ctx} />
          {facts ? (
            <Say parts={snapshotSentence(facts).parts} testId="snapshot-sentence" />
          ) : (
            <Pending title={`No orders recorded for ${brandName(ctx.brand)} in ${monthLabel(session.asOf)}`} testId="snapshot-pending" />
          )}
          <OrdersChart ctx={ctx} />
        </Panel>
      </div>
    </>
  );
}

/** Both flags mean "needs a look", so they share one hue (and a tinted row); fine is green, unknown grey. */
const TONE: Record<DemandItem["kind"], string> = { stocking: "text-look", using: "text-look", real: "text-fine", unknown: "text-missing" };

/** One verdict: its label once, then one line per brand. On a phone the label sits above its lines. */
function Verdict({ item, current, onBrand }: { item: DemandItem; current: string; onBrand: (brand: string) => void }) {
  const look = item.kind === "using" || item.kind === "stocking";
  return (
    <li
      className={cn("grid gap-0 rounded-md px-2.5 py-1.5 text-small leading-normal desk:grid-cols-[190px_1fr] desk:gap-2 desk:px-3 desk:py-2 desk:text-lead", look && "bg-look-bg")}
      data-testid={`attention-${item.kind}`}
    >
      <b className={cn("font-bold", TONE[item.kind])}>{VERDICT_LABEL[item.kind]}</b>
      <ul className="flex flex-col gap-0.5 text-ink">
        {item.entries.map((e) => (
          <li key={e.product}>
            {e.product === current ? (
              <span aria-current="true">{brandName(e.product)} (this brand)</span>
            ) : (
              <button
                type="button"
                className="hit underline decoration-muted-ink decoration-1 underline-offset-3 hover:decoration-ink"
                onClick={() => onBrand(e.product)}
                data-testid={`brand-link-${e.product}`}
              >
                {brandName(e.product)}
              </button>
            )}
            {e.detail}
            {item.tail}
          </li>
        ))}
      </ul>
    </li>
  );
}

/** Evenly spaced axis ticks from zero: a round step (1, 2, 2.5 or 5 times a power of ten). */
export function evenTicks(max: number, target = 4) {
  if (!(max > 0)) return [0];
  const raw = max / target;
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((k) => k * power).find((v) => v >= raw)!;
  const ticks: number[] = [];
  for (let v = 0; v < max + step; v += step) ticks.push(v);
  return ticks;
}

/** Space above the top gridline for the axis's "Units" label. */
const UNIT_ROOM = 30;
/** The chart's left margin: the y axis starts here. */
const CHART_LEFT = 0;

/**
 * One muted "Units" above the tick column covers every number on the axis. The axis is as wide as
 * its widest tick and starts at the chart's left edge, so the label starts where the ticks do.
 */
function UnitLabel() {
  return (
    <text data-testid="chart-unit" x={CHART_LEFT} y={13} fontSize={13} fill="var(--muted-ink)" textAnchor="start">
      Units
    </text>
  );
}

/** The band behind the hovered month. */
const HOVER_BAND = { fill: "var(--muted)" };

function OrdersChart({ ctx }: { ctx: Ctx }) {
  const { months } = useChannel(ctx);
  // On a phone there is no hover: a tapped month's values show in a line under the chart.
  const [tapped, setTapped] = useState<string | null>(null);
  if (!ctx.bundle) return <div className="h-48 animate-pulse rounded-md bg-muted" />;
  const data = months.filter((m) => m.known && m.orders !== null).map((m) => ({ month: m.month, orders: m.orders, pharmacy: m.pharmacy }));
  const pharmacy = data.some((d) => d.pharmacy !== null);
  if (!data.length) return null;
  const ticks = evenTicks(Math.max(...data.flatMap((d) => [d.orders ?? 0, d.pharmacy ?? 0])));
  const top = ticks.at(-1)!;
  const axis = { fontSize: 13, fill: "var(--chart-text)" };
  const shown = data.find((d) => d.month === tapped) ?? data.at(-1)!;
  return (
    <div className="flex flex-col gap-1.5">
      <div data-testid="chart-keys">
        <Keys items={pharmacy ? [["var(--series-orders)", "Orders"], ["var(--series-pharmacy)", "Pharmacy sales"]] : [["var(--series-orders)", "Orders"]]} />
      </div>
      <div
        className="h-56 min-w-0 desk:h-80"
        role="img"
        data-testid="orders-chart"
        aria-label={`Orders${pharmacy ? " and pharmacy sales" : ""} in units by month, ${monthLabel(data[0].month)} to ${monthLabel(data.at(-1)!.month)}`}
      >
        <ResponsiveContainer width="100%" height="100%" minWidth={0}>
          <BarChart
            data={data}
            margin={{ top: UNIT_ROOM, right: 4, bottom: 0, left: CHART_LEFT }}
            barGap={2}
            barCategoryGap="22%"
            onClick={(state) => state?.activeLabel !== undefined && setTapped(String(state.activeLabel))}
          >
            <CartesianGrid vertical={false} stroke="var(--rule)" strokeDasharray="2 3" />
            <XAxis dataKey="month" tickFormatter={(m: string) => monthShort(m)} tick={axis} tickLine={false} axisLine={{ stroke: "var(--rule)" }} />
            <YAxis
              ticks={ticks}
              domain={[0, top]}
              interval={0}
              tickFormatter={(v: number) => chartNumber(v)}
              width="auto"
              tick={axis}
              tickLine={false}
              axisLine={false}
            />
            <UnitLabel />
            <Tooltip
              labelFormatter={(m) => monthLabel(String(m))}
              formatter={(v, n) => [`${number(Number(v))} units`, n]}
              cursor={HOVER_BAND}
              wrapperClassName="max-[599px]:hidden"
              contentStyle={{ borderRadius: 4, fontSize: 13, background: "var(--panel)", border: "1px solid var(--rule)", color: "var(--ink)" }}
            />
            <Bar name="Orders" dataKey="orders" fill="var(--series-orders)" isAnimationActive={false} />
            {pharmacy && <Bar name="Pharmacy sales" dataKey="pharmacy" fill="var(--series-pharmacy)" isAnimationActive={false} />}
          </BarChart>
        </ResponsiveContainer>
      </div>
      <p className="text-small text-ink min-[600px]:hidden" data-testid="tapline" aria-live="polite">
        {monthShort(shown.month)}: orders {number(shown.orders)} units{pharmacy ? `, pharmacy sales ${number(shown.pharmacy)} units` : ""}
      </p>
    </div>
  );
}
