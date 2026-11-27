"use client";
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import type { Part } from "@/lib/monthly";
import type { Ctx } from "./app";
import { parseAmount } from "@/lib/rules";
import { brandName } from "@/lib/names";

export function Panel({
  id,
  title,
  keys,
  children,
  className,
  testId,
  label,
}: {
  id?: string;
  /** Omit when the panel's first sentence is its heading; pass label for screen readers. */
  title?: ReactNode;
  label?: string;
  keys?: ReactNode;
  children: ReactNode;
  className?: string;
  testId?: string;
}) {
  const headingId = id ? `${id}-title` : undefined;
  return (
    <section
      id={id}
      aria-labelledby={title ? headingId : undefined}
      aria-label={title ? undefined : label}
      data-testid={testId}
      className={cn(
        "flex min-w-0 flex-col gap-3 rounded-lg bg-panel p-3.5",
        className,
      )}
    >
      {(title || keys) && (
        <div className="flex flex-wrap items-baseline justify-between gap-x-3.5 gap-y-1.5">
          {title && (
            <h2 id={headingId} className="heading">
              {title}
            </h2>
          )}
          {keys}
        </div>
      )}
      {children}
    </section>
  );
}

export function Say({ parts, testId }: { parts: Part[]; testId?: string }) {
  return (
    <p className="say" data-testid={testId}>
      {parts.map((p, i) =>
        "n" in p ? (
          <span className="n" key={i} style={p.tone ? { color: `var(--series-${p.tone})` } : undefined}>
            {p.n}
          </span>
        ) : (
          <span key={i}>{p.t}</span>
        ),
      )}
    </p>
  );
}

export function Swatch({ color }: { color: string }) {
  return (
    <span
      aria-hidden
      className="inline-block h-2.5 w-3.5 flex-none rounded-xs"
      style={{ background: color }}
    />
  );
}

export function Keys({ items }: { items: [string, string][] }) {
  return (
    <div className="flex flex-wrap gap-x-3.5 gap-y-1.5 text-xs text-muted-ink">
      {items.map(([color, label]) => (
        <span key={label} className="inline-flex items-center gap-1.5">
          <Swatch color={color} />
          {label}
        </span>
      ))}
    </div>
  );
}

export function Pending({
  title,
  children,
  testId,
}: {
  title: string;
  children?: ReactNode;
  testId?: string;
}) {
  return (
    <div
      data-testid={testId ?? "pending"}
      className="flex flex-col gap-0.5 rounded-md border border-dashed border-rule p-2.5 text-small"
    >
      <b className="font-bold">{title}</b>
      {children && <span className="text-muted-ink">{children}</span>}
    </div>
  );
}

/** Arrow keys move between the buttons of a group; `activate` also selects the one reached. */
export function moveFocus(e: KeyboardEvent<HTMLElement>, activate = false) {
  const keys = ["ArrowRight", "ArrowDown", "ArrowLeft", "ArrowUp", "Home", "End"];
  if (!keys.includes(e.key)) return;
  const items = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"));
  const at = items.indexOf(document.activeElement as HTMLButtonElement);
  if (at < 0) return;
  const forward = e.key === "ArrowRight" || e.key === "ArrowDown";
  const to = e.key === "Home" ? 0 : e.key === "End" ? items.length - 1 : (at + (forward ? 1 : -1) + items.length) % items.length;
  e.preventDefault();
  items[to].focus();
  if (activate) items[to].click();
}

const amountText = (v: number | null) =>
  v === null ? "" : v.toLocaleString("en-AU", { maximumFractionDigits: 2 });

/**
 * A number Alex can change: a plan, a price, a threshold. Empty, non-numeric, zero and negative
 * entries are rejected and the previous value comes back with a short message. The whole box is
 * the click target. `neutral` is for a value that is only a default, not Alex's own.
 */
export function AssumptionInput({
  id,
  label,
  value,
  onCommit,
  prefix,
  suffix,
  disabled,
  width,
  className,
  neutral,
  placeholder,
}: {
  id: string;
  label: string;
  value: number | null;
  onCommit: (v: number) => void;
  prefix?: string;
  suffix?: string;
  disabled?: boolean;
  width?: string;
  neutral?: boolean;
  placeholder?: string;
  className?: string;
}) {
  const [text, setText] = useState(amountText(value));
  const [problem, setProblem] = useState("");
  const last = useRef(value);
  useEffect(() => {
    if (last.current !== value) {
      last.current = value;
      setText(amountText(value));
    }
  }, [value]);
  const commit = () => {
    if (text.trim() === amountText(value) && value !== null) return;
    const v = parseAmount(text);
    if (v === null) {
      setText(amountText(value));
      if (text.trim() !== "" || value !== null) setProblem("Enter a number above 0.");
      return;
    }
    setProblem("");
    last.current = v;
    setText(amountText(v));
    onCommit(v);
  };
  return (
    <span className="inline-flex flex-col gap-0.5">
      <label
        htmlFor={id}
        className={cn("field-box cursor-text justify-end gap-1", neutral && "text-muted-ink", problem && "outline-1 outline-destructive", className)}
        style={width ? { width } : undefined}
      >
        <span className="sr-only">{label}</span>
        {prefix}
        <input
          id={id}
          inputMode="decimal"
          value={text}
          disabled={disabled}
          placeholder={placeholder}
          aria-invalid={problem ? true : undefined}
          onChange={(e) => {
            setText(e.target.value);
            setProblem("");
          }}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter") commit();
          }}
          className="min-h-11 w-full min-w-0 self-stretch bg-transparent text-right outline-none"
        />
        {suffix}
      </label>
      {problem && (
        <span role="alert" className="text-small text-destructive">
          {problem}
        </span>
      )}
    </span>
  );
}

/** A table that scrolls inside its own box if it ever has to; the phone layouts are built so nothing hides off the edge. */
export function ScrollTable({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="scroll-x min-w-0" role="region" aria-label={label}>
      {children}
    </div>
  );
}

export function useCopy() {
  const [status, setStatus] = useState("");
  const [fallback, setFallback] = useState<{ label: string; text: string } | null>(
    null,
  );
  async function copy(text: string, label: string) {
    try {
      await navigator.clipboard.writeText(text);
      setStatus(`${label} copied`);
      setFallback(null);
    } catch {
      setFallback({ label, text });
      setStatus("Select the text below and press Cmd+C or Ctrl+C.");
    }
  }
  return { status, fallback, copy };
}

export function CopyFallback({
  fallback,
  status,
}: {
  fallback: { label: string; text: string } | null;
  status: string;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (fallback) {
      ref.current?.focus();
      ref.current?.select();
    }
  }, [fallback]);
  return (
    <>
      {fallback && (
        <textarea
          ref={ref}
          aria-label={`Copy ${fallback.label}`}
          readOnly
          value={fallback.text}
          className="field-box min-h-32 text-small"
        />
      )}
      <p
        role="status"
        aria-live="polite"
        className={status ? "text-small text-ink" : "sr-only"}
      >
        {status}
      </p>
    </>
  );
}

/**
 * Buttons: Archivo 700 15 px. The primary is ink, outside the colour palette. Full width on a phone,
 * natural width from 900 px. Disabled: no fill colour, a readable label, a not-allowed cursor.
 */
export function Btn({
  children,
  variant = "line",
  className,
  ...props
}: React.ComponentProps<"button"> & { variant?: "pri" | "line" | "light" }) {
  return (
    <button
      type="button"
      {...props}
      className={cn(
        "inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-lg px-4.5 text-lead font-bold desk:w-auto disabled:cursor-not-allowed disabled:bg-sub disabled:text-muted-ink",
        variant === "pri" && "bg-primary text-primary-foreground hover:opacity-90",
        variant === "light" && "w-auto bg-white/10 text-top-fg hover:bg-white/20",
        variant === "line" && "bg-sub text-ink hover:bg-rule",
        className,
      )}
    >
      {children}
    </button>
  );
}

/**
 * The brand picker, shown as the heading of what belongs to one brand. One shared selection
 * (ctx.brand) drives every step.
 */
export function BrandPicker({ ctx, className }: { ctx: Ctx; className?: string }) {
  return (
    <h2 className={cn("relative inline-flex items-center self-start text-display font-bold", className)}>
      <label className="relative inline-flex items-center">
        <span className="sr-only">Brand</span>
        <select
          value={ctx.brand}
          onChange={(e) => ctx.chooseBrand(e.target.value)}
          disabled={ctx.busy}
          data-testid="brand-select"
          style={{ fieldSizing: "content" } as React.CSSProperties}
          className="min-h-11 cursor-pointer appearance-none rounded-sm bg-transparent pr-6 font-bold text-ink"
        >
          {ctx.session.dataset.products.map((b) => (
            <option key={b} value={b}>
              {brandName(b)}
            </option>
          ))}
        </select>
        <span aria-hidden className="pointer-events-none absolute right-0.5 text-lead font-normal text-muted-ink">
          ▾
        </span>
      </label>
    </h2>
  );
}
