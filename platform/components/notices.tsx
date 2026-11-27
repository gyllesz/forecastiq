"use client";
import type { Ctx } from "./app";
import { NO_FORECAST } from "@/lib/rules";

/** Brands the engine could not forecast say so on every tab, in the same words. */
export function NoForecast({ ctx }: { ctx: Ctx }) {
  if (ctx.forecast) return null;
  return (
    <p role="note" data-testid="no-forecast" className="rounded-md bg-panel p-3 text-small">
      {NO_FORECAST}
    </p>
  );
}
