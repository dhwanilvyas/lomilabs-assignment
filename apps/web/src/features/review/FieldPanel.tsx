import type { ExtractedValueDto } from "@lomi/core";
import { CheckCheck, Inbox, Keyboard, PartyPopper } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { plural } from "@/shared/lib/format";
import { toastError } from "@/shared/lib/toast-error";
import { Button } from "@/shared/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/shared/ui/tabs";
import { useBulkApprove } from "./api";
import { FieldCard } from "./FieldCard";
import { useSelection } from "./selection";
import { tabOf, type Tab } from "./status";

const TABS: { id: Tab; title: string; empty: string; hint?: string }[] = [
  { id: "review", title: "To review", empty: "" },
  { id: "approved", title: "Approved", empty: "No approved values on this version yet." },
  { id: "corrected", title: "Corrected", empty: "No corrections on this version yet." },
  {
    id: "carried",
    title: "Carried over",
    empty: "",
    hint: "Evidence unchanged since the previous version, so these reviews were kept. Open one to change its review.",
  },
];

export function FieldPanel({ documentId, values, reviewable }: { documentId: string; values: ExtractedValueDto[]; reviewable: boolean }) {
  const lists = useMemo(() => {
    const m: Record<Tab, ExtractedValueDto[]> = { review: [], approved: [], corrected: [], carried: [] };
    for (const v of values) m[tabOf(v)].push(v);
    // in To review, values that match the previous review go last, under their own bulk-approve header
    m.review.sort((a, b) => Number(a.matchesPrevious) - Number(b.matchesPrevious));
    return m;
  }, [values]);
  const visibleTabs = TABS.filter((t) => t.id !== "carried" || lists.carried.length > 0);

  const [tab, setTab] = useState<Tab>(() => (lists.review.length ? "review" : (visibleTabs.find((t) => lists[t.id].length)?.id ?? "review")));
  const active = lists[tab];

  useFollowSelection(values, tab, setTab, active);
  useReviewShortcuts(active, reviewable, visibleTabs.map((t) => t.id).join(","), tab, setTab);

  return (
    <Tabs value={tab} onValueChange={(t) => setTab(t as Tab)} className="min-h-full">
      <div className="sticky top-0 z-10 bg-background px-4 pt-2">
        <TabsList>
          {visibleTabs.map((t) => (
            <TabsTrigger key={t.id} value={t.id}>
              {t.title}
              <span
                className={
                  t.id === "review" && lists.review.length > 0
                    ? "tag tone-pending rounded-full px-1.5 text-[11px] leading-4 tabular-nums"
                    : "text-xs font-normal text-muted-foreground tabular-nums"
                }
              >
                {lists[t.id].length}
              </span>
            </TabsTrigger>
          ))}
        </TabsList>
      </div>

      {visibleTabs.map((t) => (
        <TabsContent key={t.id} value={t.id} className="flex flex-col gap-2.5 p-4">
          {t.id === "review" ? (
            <ReviewTab documentId={documentId} items={lists.review} total={values.length} reviewable={reviewable} />
          ) : lists[t.id].length === 0 ? (
            <Empty text={t.empty} />
          ) : (
            <>
              {t.hint && <p className="px-1 text-xs text-muted-foreground">{t.hint}</p>}
              {lists[t.id].map((v) => (
                <FieldCard key={v.id} documentId={documentId} value={v} reviewable={reviewable} />
              ))}
            </>
          )}
        </TabsContent>
      ))}
    </Tabs>
  );
}

function ReviewTab({ documentId, items, total, reviewable }: { documentId: string; items: ExtractedValueDto[]; total: number; reviewable: boolean }) {
  const bulk = useBulkApprove(documentId);
  const changed = items.filter((v) => !v.matchesPrevious);
  const matches = items.filter((v) => v.matchesPrevious);

  if (items.length === 0) {
    return (
      <div className="flex items-center gap-3 rounded-xl border border-approved/30 bg-approved/8 px-4 py-3 text-sm">
        <PartyPopper className="size-5 text-approved" />
        <div>
          <div className="font-medium">All {plural(total, "value")} reviewed</div>
          <div className="text-xs text-muted-foreground">Nothing needs your attention on this version.</div>
        </div>
      </div>
    );
  }

  return (
    <>
      {reviewable && (
        <p className="flex flex-wrap items-center gap-1.5 px-1 text-[11px] text-muted-foreground">
          <Keyboard className="size-3.5" />
          <Kbd>↑</Kbd>
          <Kbd>↓</Kbd> move · <Kbd>←</Kbd>
          <Kbd>→</Kbd> tabs · <Kbd>A</Kbd> approve · <Kbd>F</Kbd> fix
        </p>
      )}
      {changed.map((v) => (
        <FieldCard key={v.id} documentId={documentId} value={v} reviewable={reviewable} />
      ))}
      {matches.length > 0 && (
        <section aria-label="Matches your previous review" className="mt-2 flex flex-col gap-2.5">
          <div className="flex items-start justify-between gap-3 rounded-xl border border-dashed px-3 py-2.5">
            <div className="min-w-0">
              <h3 className="text-sm font-semibold">Matches your previous review · {matches.length}</h3>
              <p className="text-xs text-muted-foreground">The evidence changed, but each new value equals what was signed off on the previous version.</p>
            </div>
            {reviewable && (
              <Button
                size="sm"
                variant="outline"
                className="h-7 shrink-0"
                disabled={bulk.isPending}
                onClick={() =>
                  bulk.mutate(
                    matches.map((v) => v.id),
                    { onSuccess: (r) => toast.success(`Approved ${plural(r.approved, "value")}`), onError: toastError },
                  )
                }
              >
                <CheckCheck /> Approve all
              </Button>
            )}
          </div>
          {matches.map((v) => (
            <FieldCard key={v.id} documentId={documentId} value={v} reviewable={reviewable} />
          ))}
        </section>
      )}
    </>
  );
}

function Empty({ text }: { text: string }) {
  return (
    <div className="flex flex-col items-center gap-2 py-10 text-center text-sm text-muted-foreground">
      <Inbox className="size-5" />
      {text}
    </div>
  );
}

function Kbd({ children }: { children: string }) {
  return <kbd className="rounded-[4px] border bg-muted px-1 font-mono text-[10px] text-foreground">{children}</kbd>;
}

const scrollCardIntoView = (id: string) => document.querySelector(`[data-card="${id}"]`)?.scrollIntoView({ behavior: "smooth", block: "nearest" });

/**
 * Keeps the panel in step with the selection:
 *  - clicking a highlight on the PDF opens the tab its field is in;
 *  - when the selected field leaves the open tab because it was just
 *    reviewed, the next field in that tab is selected (review, review, review…).
 */
function useFollowSelection(values: ExtractedValueDto[], tab: Tab, setTab: (t: Tab) => void, active: ExtractedValueDto[]) {
  const { selectedId, source, nonce, select } = useSelection();
  const last = useRef<{ id: string; index: number } | null>(null);

  useEffect(() => {
    if (source !== "pdf" || !selectedId) return;
    const v = values.find((x) => x.id === selectedId);
    if (v && tabOf(v) !== tab) setTab(tabOf(v));
    // only on a new pdf click, not when values refresh
  }, [selectedId, source, nonce]);

  useEffect(() => {
    const index = active.findIndex((v) => v.id === selectedId);
    if (index >= 0) {
      last.current = { id: selectedId!, index };
      return;
    }
    const prev = last.current;
    last.current = null;
    // the selected card was in this tab a moment ago and its status changed → advance
    if (prev && prev.id === selectedId && values.some((v) => v.id === selectedId && tabOf(v) !== tab)) {
      const next = active[Math.min(prev.index, active.length - 1)];
      if (next) {
        select(next.id, "panel");
        requestAnimationFrame(() => scrollCardIntoView(next.id));
      }
    }
  }, [active, selectedId, values, tab, select]);
}

/**
 * ↑/↓ (or J/K) move through the open tab's fields (the PDF scrolls to each
 * highlight), ←/→ switch tabs, A approves, F opens the fix form. Ignored
 * while typing or when a tab button has focus (it handles arrows itself).
 */
function useReviewShortcuts(ordered: ExtractedValueDto[], reviewable: boolean, tabList: string, tab: Tab, setTab: (t: Tab) => void) {
  const select = useSelection((s) => s.select);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (e.metaKey || e.ctrlKey || e.altKey || t?.closest("input, textarea, select, [contenteditable], [role=dialog], [role=tab], [role=listbox]")) return;
      const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
      const current = useSelection.getState().selectedId;
      const idx = ordered.findIndex((v) => v.id === current);

      if (key === "ArrowDown" || key === "ArrowUp" || key === "j" || key === "k") {
        if (!ordered.length) return;
        e.preventDefault();
        const down = key === "ArrowDown" || key === "j";
        const next = idx < 0 ? 0 : down ? Math.min(ordered.length - 1, idx + 1) : Math.max(0, idx - 1);
        const v = ordered[next]!;
        select(v.id, "panel");
        scrollCardIntoView(v.id);
      } else if (key === "ArrowLeft" || key === "ArrowRight") {
        const tabs = tabList.split(",") as Tab[];
        const at = tabs.indexOf(tab);
        if (at < 0) return;
        e.preventDefault();
        const next = tabs[(at + (key === "ArrowRight" ? 1 : tabs.length - 1)) % tabs.length]!;
        setTab(next);
      } else if (reviewable && current && (key === "a" || key === "f")) {
        const btn = document.querySelector<HTMLButtonElement>(key === "a" ? `[data-approve="${current}"]` : `[data-correct="${current}"]`);
        if (btn && !btn.disabled) {
          e.preventDefault();
          btn.click();
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [ordered, reviewable, select, tabList, tab, setTab]);
}
