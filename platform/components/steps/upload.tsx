"use client";
import { useId, useRef, useState, type DragEvent } from "react";
import { Btn } from "@/components/kit";
import { cn } from "@/lib/utils";
import { useEngine } from "@/components/engine-context";
import {
  buildForecast,
  checkSet,
  filesStatus,
  inspectFile,
  KIND_LABEL,
  KINDS,
  UploadError,
  type Classified,
  type FileSet,
  type Kind,
} from "@/lib/upload";

type Busy = null | "reading" | "building";

const SAMPLE_FILES = ["orders.xlsx", "pharmacy-sales.xlsx", "wholesaler-stock.xlsx"];

/** While a file is read its kind is not known; its name usually says it. Confirmed once read. */
function guessKind(name: string): Kind | null {
  if (/order|purchas/i.test(name)) return "orders";
  if (/sales/i.test(name)) return "sales";
  if (/stock|soh/i.test(name)) return "stock";
  return null;
}

/** A file in the list: read, or still being read. */
type Row = { name: string; file: Classified | null };

/**
 * Step 1. One action: upload this month's files. Each file shows "Reading..." until it is read;
 * then one status sentence under the list says how far they run. Once all three are read, the
 * forecast builds without a second click and onReady(datasetId, notes) hands over.
 */
export function UploadStep({
  onReady,
  onBusy,
}: {
  onReady: (datasetId: string, notes?: string[]) => void;
  /** Reading and building are shown in the top bar's busy text. */
  onBusy?: (state: Busy) => void;
}) {
  const engine = useEngine();
  const inputId = useId();
  const input = useRef<HTMLInputElement>(null);
  const [files, setFiles] = useState<Classified[]>([]);
  const [reading, setReading] = useState<string[]>([]);
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusyState] = useState<Busy>(null);
  const [over, setOver] = useState(false);
  const setBusy = (b: Busy) => {
    setBusyState(b);
    onBusy?.(b);
  };

  const status = checkSet(files);
  const sentence = reading.length ? null : filesStatus(files);
  const fail = (e: unknown) => (e instanceof UploadError ? e.message : "Something went wrong. Try again.");

  async function build(list: Classified[]) {
    setBusy("building");
    setErrors([]);
    try {
      const set = Object.fromEntries(list.map((f) => [f.kind, f])) as unknown as FileSet;
      const built = await buildForecast(set, engine ?? undefined);
      onReady(built.datasetId, built.notes);
    } catch (e) {
      setErrors([fail(e)]);
      setBusy(null);
    }
  }

  async function add(list: FileList | File[]) {
    const picked = [...list];
    if (!picked.length) return;
    setBusy("reading");
    setReading(picked.map((f) => f.name));
    const next = [...files];
    const found: string[] = [];
    for (const file of picked) {
      try {
        const read = await inspectFile(file.name, new Uint8Array(await file.arrayBuffer()));
        // A newer file of the same kind replaces the old one only when it is the same file name.
        const at = next.findIndex((f) => f.name === read.name);
        if (at >= 0) next[at] = read;
        else next.push(read);
      } catch (e) {
        found.push(fail(e));
      }
      setReading((r) => r.filter((n) => n !== file.name));
      setFiles([...next].sort((a, b) => KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind)));
    }
    next.sort((a, b) => KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind));
    setFiles(next);
    setErrors(found);
    setBusy(null);
    if (input.current) input.current.value = "";
    if (!found.length && checkSet(next).ready) await build(next);
  }

  // Invented demo workbooks served from public/sample, for a visitor who has no files of their own.
  async function loadSamples() {
    setBusy("reading");
    try {
      const picked = await Promise.all(
        SAMPLE_FILES.map(async (name) => {
          const res = await fetch(`/sample/${name}`);
          if (!res.ok) throw new Error(name);
          return new File([await res.blob()], name);
        }),
      );
      await add(picked);
    } catch {
      setErrors(["The sample files could not be loaded. Try again."]);
      setBusy(null);
    }
  }

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    void add(e.dataTransfer.files);
  };

  const missing = status.missing.map((k) => KIND_LABEL[k].toLowerCase());
  // Only reading holds the controls; while the forecast builds they stay as drawn, ready for a new set.
  const working = busy === "reading";
  const rows: Row[] = [
    ...files.filter((f) => !reading.includes(f.name)).map((f) => ({ name: f.name, file: f })),
    ...reading.map((name) => ({ name, file: null })),
  ];

  return (
    <section className="flex w-full flex-col gap-3 rounded-lg bg-panel p-3.5 desk:mx-auto desk:max-w-160" aria-label="Upload" data-testid="upload-step">
      <div
        data-testid="drop-zone"
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={onDrop}
        className={cn(
          "flex flex-col items-center justify-center gap-2.5 rounded-xl border-2 border-dashed border-rule px-3 py-6 text-center text-small text-muted-ink",
          over && "border-ink bg-sub",
        )}
      >
        <Btn variant="pri" className="w-auto" disabled={working} onClick={() => input.current?.click()} data-testid="upload-files">
          {"Upload this month's files"}
        </Btn>
        <span>Orders, pharmacy sales and wholesaler stock, as CSV or Excel. Or drop them here.</span>
        <button
          type="button"
          disabled={working}
          onClick={() => void loadSamples()}
          className="min-h-11 px-2 font-semibold text-ink underline underline-offset-4 enabled:hover:opacity-80 disabled:cursor-not-allowed disabled:text-muted-ink"
          data-testid="use-samples"
        >
          Use sample files
        </button>
        <input
          id={inputId}
          ref={input}
          data-testid="file-input"
          type="file"
          multiple
          hidden
          accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
          disabled={working}
          onChange={(e) => e.target.files && void add(e.target.files)}
        />
      </div>

      {rows.length > 0 && (
        <ul className="flex flex-col" aria-label="Files added" data-testid="file-list">
          {rows.map(({ name, file: f }) => (
            <li key={name} className="flex min-h-13 items-center justify-between gap-2 border-b border-rule text-small" data-testid={f ? `file-${f.kind}` : "file-reading"}>
              <span className="flex min-w-0 flex-col">
                {(f || guessKind(name)) && <span className="text-lead font-semibold">{KIND_LABEL[f?.kind ?? guessKind(name)!]}</span>}
                <span className="truncate text-muted-ink">{name}</span>
              </span>
              {f ? (
                <button
                  type="button"
                  aria-label={`Remove ${KIND_LABEL[f.kind]}`}
                  disabled={working}
                  className="-mr-2 inline-flex size-11 flex-none items-center justify-center text-title text-muted-ink enabled:hover:text-ink disabled:cursor-not-allowed"
                  onClick={() => setFiles(files.filter((x) => x !== f))}
                >
                  <span aria-hidden>×</span>
                </button>
              ) : (
                <span className="inline-flex min-h-11 flex-none items-center gap-2 text-muted-ink">
                  <span className="inline-block size-3.5 animate-spin rounded-full border-2 border-rule border-t-muted-ink" aria-hidden />
                  Reading...
                </span>
              )}
            </li>
          ))}
        </ul>
      )}

      {sentence && (
        <p className={cn("text-title leading-snug font-semibold text-pretty", sentence.tone === "good" ? "text-fine" : "text-look")} data-testid="files-end">
          {sentence.text}
        </p>
      )}

      {[...errors, ...status.problems].map((message) => (
        <p key={message} role="alert" data-testid="upload-error" className="rounded-md bg-look-bg p-3 text-small">
          {message}
        </p>
      ))}

      {files.length > 0 && !reading.length && !status.ready && !status.problems.length && (
        <p className="text-small text-muted-ink" data-testid="still-needed">
          Still needed: {missing.join(", ")}.
        </p>
      )}

      {status.ready && !working && errors.length > 0 && (
        <div>
          <Btn onClick={() => void build(files)} data-testid="build-again">
            Try again
          </Btn>
        </div>
      )}
    </section>
  );
}
