"use client";

import { useMemo, useState } from "react";
import { Link, useRouter } from "@/i18n/navigation";

export interface EventOption {
  id: number;
  name: string;
  kind: string;
  dateLabel: string;
  kindLabel: string;
  setLabel: string | null;
  playerCount: number;
}

export interface EventSelectorLabels {
  toggle: string;
  toggleCount: string;
  resetDefault: string;
  searchPlaceholder: string;
  filterAll: string;
  filterImportant: string;
  filterMain: string;
  filterShowdown: string;
  selectVisible: string;
  clear: string;
  apply: string;
  cancel: string;
  players: string;
  empty: string;
  removeEvent: string;
  selectedLabel: string;
}

type QuickFilter = "all" | "important" | "main" | "showdown";

export function EventSelector({
  events,
  selectedIds,
  labels,
}: {
  events: EventOption[];
  selectedIds: number[];
  labels: EventSelectorLabels;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<number[]>(selectedIds);
  const [query, setQuery] = useState("");
  const [quick, setQuick] = useState<QuickFilter>("all");

  const byId = useMemo(() => new Map(events.map((e) => [e.id, e])), [events]);
  const draftSet = useMemo(() => new Set(draft), [draft]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return events.filter((e) => {
      if (quick === "important" && e.kind !== "main" && e.kind !== "showdown" && e.playerCount < 128) return false;
      if (quick === "main" && e.kind !== "main") return false;
      if (quick === "showdown" && e.kind !== "showdown") return false;
      if (!q) return true;
      return (
        e.name.toLowerCase().includes(q) ||
        e.dateLabel.toLowerCase().includes(q) ||
        (e.setLabel?.toLowerCase().includes(q) ?? false)
      );
    });
  }, [events, query, quick]);

  const toggle = (id: number) => {
    setDraft((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : prev.length < 100 ? [...prev, id] : prev));
  };

  const applyIds = (ids: number[]) => {
    setOpen(false);
    if (ids.length === 0) router.push("/meta");
    else router.push({ pathname: "/meta", query: { events: ids.join(",") } });
  };

  const pill = (active: boolean) =>
    `rounded-full border px-3 py-1 text-xs transition ${active ? "border-accent bg-surface-2 text-text" : "border-border text-muted hover:bg-surface hover:text-text"}`;

  const active = selectedIds.length > 0;

  return (
    <div className="mt-4">
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => {
            if (!open) setDraft(selectedIds);
            setOpen((v) => !v);
          }}
          aria-expanded={open}
          className={`rounded-full border px-3 py-1 text-sm transition ${active || open ? "border-accent bg-surface-2 text-text" : "border-border text-muted hover:bg-surface hover:text-text"}`}
        >
          {active ? labels.toggleCount.replace("{count}", String(selectedIds.length)) : labels.toggle}
        </button>
        {active && (
          <Link href="/meta" className="text-sm text-muted underline decoration-dotted underline-offset-4 hover:text-text">
            {labels.resetDefault}
          </Link>
        )}
      </div>

      {active && !open && (
        <ul className="mt-3 flex flex-wrap gap-2" aria-label={labels.selectedLabel}>
          {selectedIds.map((id) => {
            const ev = byId.get(id);
            const title = ev ? ev.name : `#${id}`;
            return (
              <li key={id} className="inline-flex items-center gap-1.5 rounded-md border border-border bg-surface px-2.5 py-1 text-xs">
                <span className="max-w-xs truncate font-medium">{title}</span>
                <button
                  type="button"
                  onClick={() => applyIds(selectedIds.filter((x) => x !== id))}
                  aria-label={labels.removeEvent.replace("{name}", title)}
                  className="text-muted hover:text-text"
                >
                  ×
                </button>
              </li>
            );
          })}
        </ul>
      )}

      {open && (
        <div className="mt-3 rounded-xl border border-border bg-surface p-4">
          <div className="flex flex-wrap items-center gap-3">
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={labels.searchPlaceholder}
              className="min-w-[220px] flex-1 rounded-md border border-border bg-bg px-3 py-1.5 text-sm"
            />
            <div className="flex flex-wrap gap-1.5" role="group">
              {(
                [
                  ["all", labels.filterAll],
                  ["important", labels.filterImportant],
                  ["main", labels.filterMain],
                  ["showdown", labels.filterShowdown],
                ] as const
              ).map(([k, label]) => (
                <button key={k} type="button" onClick={() => setQuick(k)} className={pill(quick === k)}>
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
            <div className="flex gap-3">
              <button
                type="button"
                onClick={() => {
                  const next = new Set(draft);
                  for (const e of filtered) {
                    if (next.size >= 100) break;
                    next.add(e.id);
                  }
                  setDraft([...next]);
                }}
                className="underline decoration-dotted underline-offset-4 hover:text-text"
              >
                {labels.selectVisible}
              </button>
              <button type="button" onClick={() => setDraft([])} className="underline decoration-dotted underline-offset-4 hover:text-text">
                {labels.clear}
              </button>
            </div>
            <span>{labels.toggleCount.replace("{count}", String(draft.length))}</span>
          </div>

          {filtered.length === 0 ? (
            <p className="mt-3 py-6 text-center text-sm text-muted">{labels.empty}</p>
          ) : (
            <ul className="mt-3 max-h-72 divide-y divide-border overflow-y-auto rounded-lg border border-border bg-bg">
              {filtered.map((e) => {
                const checked = draftSet.has(e.id);
                return (
                  <li key={e.id}>
                    <label className="flex cursor-pointer items-center gap-3 px-3 py-2 text-sm hover:bg-surface">
                      <input type="checkbox" checked={checked} onChange={() => toggle(e.id)} className="size-4 accent-[var(--accent)]" />
                      <span className="w-24 shrink-0 text-xs tabular-nums text-muted">{e.dateLabel}</span>
                      <span className="min-w-0 flex-1 truncate font-medium">{e.name}</span>
                      <span className="hidden shrink-0 items-center gap-2 text-xs text-muted sm:flex">
                        <span>{e.kindLabel}</span>
                        {e.setLabel && <span>· {e.setLabel}</span>}
                        {e.playerCount > 0 && <span>· {labels.players.replace("{count}", String(e.playerCount))}</span>}
                      </span>
                    </label>
                  </li>
                );
              })}
            </ul>
          )}

          <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
            <button type="button" onClick={() => setOpen(false)} className="rounded-md border border-border px-3 py-1.5 text-sm hover:bg-surface-2">
              {labels.cancel}
            </button>
            <button
              type="button"
              disabled={draft.length === 0}
              onClick={() => applyIds(draft)}
              className="rounded-md bg-accent px-4 py-1.5 text-sm font-semibold text-accent-ink disabled:opacity-40"
            >
              {labels.apply}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
