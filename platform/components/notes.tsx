"use client";
import { useState } from "react";
import type { Ctx } from "./app";
import type { Note } from "@/lib/contract";
import { monthLabel } from "@/lib/format";
import { Btn, Pending } from "./kit";

export function NoteBox({ ctx, month }: { ctx: Ctx; month: string }) {
  const [text, setText] = useState("");
  const [status, setStatus] = useState("");
  const notes = ctx.bundle?.notes;
  const list: Note[] = notes?.state === "ok" ? notes.data.filter((n) => n.month === month) : [];
  const readOnly = ctx.readOnly;
  async function save() {
    if (!text.trim()) return;
    const res = await ctx.engine.post<Note>("/notes", {
      by: "Alex",
      month,
      product: ctx.brand,
      text: text.trim(),
    });
    if (res.state === "ok") {
      setText("");
      setStatus("Note saved");
      await ctx.reloadBrand();
    } else setStatus(res.state === "pending" ? "Saving notes is pending in the engine." : res.state === "readonly" ? "Saved data is read only." : "The note was not saved.");
  }
  return (
    <div className="flex flex-col gap-2" data-testid="notes">
      {list.length > 0 && (
        <ul className="flex flex-col gap-1.5">
          {list.map((n, i) => (
            <li key={n.id ?? i} className="border-l-2 border-override pl-2 text-small">
              <span className="text-small font-semibold text-override">
                {n.by}, note on {monthLabel(month)}
              </span>
              <p>{n.text}</p>
            </li>
          ))}
        </ul>
      )}
      {notes?.state === "pending" && !readOnly && (
        <Pending title="Notes: pending">The engine does not store notes yet.</Pending>
      )}
      {!readOnly && notes?.state !== "pending" && (
        <>
          <label htmlFor={`note-${month}`} className="sr-only">
            Note on {monthLabel(month)}
          </label>
          <textarea
            id={`note-${month}`}
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={2}
            className="w-full rounded-md border border-input bg-panel p-2 text-small"
          />
          <div>
            <Btn onClick={save} disabled={!text.trim()}>
              Save note
            </Btn>
          </div>
        </>
      )}
      <p role="status" aria-live="polite" className={status ? "text-small text-stock" : "sr-only"}>
        {status}
      </p>
    </div>
  );
}
