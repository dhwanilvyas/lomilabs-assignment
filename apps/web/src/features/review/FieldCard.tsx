import { toastError } from "@/shared/lib/toast-error";
import type { ExtractedValueDto } from "@lomi/core";
import { ArrowRight, Check, History, Pencil, SearchX, TriangleAlert, UserPen } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { cn } from "@/shared/lib/utils";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import { Textarea } from "@/shared/ui/textarea";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/shared/ui/tooltip";
import { useReview } from "./api";
import { useSelection } from "./selection";
import { statusTone } from "./status";

interface Props {
  documentId: string;
  value: ExtractedValueDto;
  reviewable: boolean;
}

export function FieldCard({ documentId, value: v, reviewable }: Props) {
  const { selectedId, source, nonce, select } = useSelection();
  const selected = selectedId === v.id;
  const ref = useRef<HTMLDivElement>(null);
  const [mode, setMode] = useState<"view" | "actions" | "correct">("view");
  const review = useReview(documentId);
  const tone = statusTone(v);

  // When the highlight on the PDF was clicked, bring this card into view.
  useEffect(() => {
    if (selected && source === "pdf") ref.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [selected, source, nonce]);

  useEffect(() => {
    if (!selected) setMode("view");
  }, [selected]);

  const submit = (body: Parameters<typeof review.mutate>[0]["body"]) =>
    review.mutate(
      { valueId: v.id, body },
      {
        onSuccess: () => {
          setMode("view");
          toast.success(body.action === "approve" ? `${v.label} approved` : `${v.label} corrected`);
        },
        onError: toastError,
      },
    );

  const showActions = reviewable && (v.status === "pending" || mode === "actions" || mode === "correct");

  return (
    <div
      ref={ref}
      data-card={v.id}
      role="button"
      tabIndex={0}
      onClick={() => select(v.id, "panel")}
      onKeyDown={(e) => e.target === e.currentTarget && e.key === "Enter" && select(v.id, "panel")}
      className={cn(
        "group relative cursor-pointer rounded-xl border bg-card p-3.5 text-left shadow-xs transition-all outline-none",
        "border-l-4 hover:border-foreground/20 hover:shadow-sm focus-visible:ring-2 focus-visible:ring-ring/50",
        tone.border,
        v.isGap && "border-dashed",
        selected && "bg-[color-mix(in_srgb,var(--hl)_6%,var(--tint-base))] shadow-md ring-2 ring-[var(--hl)] ring-offset-1 ring-offset-background",
      )}
      style={{ "--hl": `var(${tone.cssVar})` } as React.CSSProperties}
    >
      {/* header */}
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
            {v.label}
            <span className="rounded bg-muted px-1 py-px font-mono text-[10px] uppercase">{v.fieldType}</span>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {v.carriedOver && v.review && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Badge variant="outline" className="gap-1 text-[10px] font-normal">
                  <History className="size-3" /> from v{v.review.carriedFromVersion}
                </Badge>
              </TooltipTrigger>
              <TooltipContent>Evidence unchanged since v{v.review.carriedFromVersion}, so its review was carried over.</TooltipContent>
            </Tooltip>
          )}
          {v.source === "reviewer" && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Badge variant="outline" className="gap-1 text-[10px] font-normal">
                  <UserPen className="size-3" /> Added by you
                </Badge>
              </TooltipTrigger>
              <TooltipContent>Defined by a reviewer from a text selection, not extracted by the model.</TooltipContent>
            </Tooltip>
          )}
          {v.changeKind === "changed" && v.status === "pending" && (
            <Tooltip>
              <TooltipTrigger asChild>
                <span className="tag tone-changed rounded-full px-2 py-0.5 text-[11px] font-medium">Changed</span>
              </TooltipTrigger>
              <TooltipContent>The evidence differs from the previous version.</TooltipContent>
            </Tooltip>
          )}
          <span className={cn("tag rounded-full px-2 py-0.5 text-[11px] font-medium", tone.tone)}>{v.isGap && v.status === "approved" ? "Confirmed missing" : tone.label}</span>
        </div>
      </div>

      {/* value */}
      <div className="mt-1.5">
        {v.isGap ? (
          <div className="flex items-center gap-1.5 text-[15px] font-medium text-muted-foreground">
            <SearchX className="size-4" /> Not found
          </div>
        ) : v.status === "corrected" && v.review?.correctedValue ? (
          <div className="flex flex-wrap items-center gap-x-2 text-[15px]">
            <span className="text-muted-foreground line-through decoration-1">{v.value}</span>
            <ArrowRight className="size-3.5 text-muted-foreground" />
            <span className="font-semibold">{v.review.correctedValue}</span>
          </div>
        ) : (
          <div className="text-[15px] font-semibold break-words">{v.value}</div>
        )}
        {v.isGap && v.status === "corrected" && v.review?.correctedValue && (
          <div className="mt-0.5 text-[15px] font-semibold">
            <ArrowRight className="mr-1 inline size-3.5 text-muted-foreground" />
            {v.review.correctedValue}
          </div>
        )}
      </div>

      {/* why it's a gap */}
      {v.isGap && (
        <div className="mt-2 rounded-lg bg-muted/60 px-2.5 py-2 text-xs text-muted-foreground">
          {v.gapReason}
          {v.rejectedValue && (
            <div className="mt-1 flex gap-1.5 text-[11px]">
              <TriangleAlert className="mt-px size-3 shrink-0 text-changed" />
              <span>
                The model suggested <span className="font-medium text-foreground">“{v.rejectedValue}”</span>
                {v.rejectedEvidence && <> quoting “{v.rejectedEvidence}”</>} — rejected because it isn't backed by the document text.
              </span>
            </div>
          )}
        </div>
      )}

      {/* source quote: the exact passage the value was taken from (verified verbatim) */}
      {v.evidence && (
        <p className="mt-1 line-clamp-2 font-mono text-[11px] leading-relaxed text-muted-foreground" title={v.evidence}>
          <Evidence evidence={v.evidence} value={v.value} />
        </p>
      )}

      {/* previous version */}
      {v.previous && v.changeKind !== "unchanged" && <PreviousValue v={v} />}

      {v.review?.note && <p className="mt-2 text-xs text-muted-foreground italic">“{v.review.note}”</p>}

      {/* actions */}
      {reviewable && (
        <div className={cn(showActions || mode === "correct" ? "mt-3" : "mt-1.5")} onClick={(e) => e.stopPropagation()}>
          {mode === "correct" ? (
            <CorrectForm
              initial={v.review?.correctedValue ?? v.value ?? ""}
              initialNote={v.review?.note ?? ""}
              pending={review.isPending}
              onCancel={() => setMode(v.status === "pending" ? "view" : "actions")}
              onSubmit={(value, note) => submit({ action: "correct", value, note: note || undefined })}
            />
          ) : showActions ? (
            <div className="flex gap-2">
              <Button
                size="sm"
                data-approve={v.id}
                className="flex-1 bg-approved text-white hover:bg-approved/90"
                disabled={review.isPending}
                onClick={() => submit({ action: "approve" })}
              >
                <Check /> {v.isGap ? "Confirm missing" : "Approve"}
              </Button>
              <Button size="sm" variant="outline" data-correct={v.id} className="flex-1" disabled={review.isPending} onClick={() => setMode("correct")}>
                <Pencil /> {v.isGap ? "Enter value" : "Fix"}
              </Button>
            </div>
          ) : (
            <button
              type="button"
              className="text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
              onClick={() => setMode("actions")}
            >
              Change review
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/** The quote, with the extracted value marked inside it. */
function Evidence({ evidence, value }: { evidence: string; value: string | null }) {
  const at = value ? evidence.indexOf(value) : -1;
  if (at < 0 || !value) return <>“{evidence}”</>;
  return (
    <>
      “{evidence.slice(0, at)}
      <mark className="rounded-sm bg-[color-mix(in_srgb,var(--hl)_18%,transparent)] px-0.5 text-foreground">{value}</mark>
      {evidence.slice(at + value.length)}”
    </>
  );
}

function PreviousValue({ v }: { v: ExtractedValueDto }) {
  const p = v.previous!;
  const shown = p.review?.action === "correct" ? p.review.correctedValue : p.value;
  return (
    <div className="mt-2 rounded-lg border border-dashed px-2.5 py-2 text-xs">
      <div className="mb-0.5 font-medium text-muted-foreground">In v{p.versionNumber}</div>
      <div className="flex flex-wrap items-center gap-x-1.5">
        {p.value === null ? <span className="text-muted-foreground">Not found</span> : <span className={cn(p.review?.action === "correct" && "line-through")}>{p.value}</span>}
        {p.review?.action === "correct" && (
          <>
            <ArrowRight className="size-3 text-muted-foreground" />
            <span className="font-medium">{shown}</span>
          </>
        )}
        <span className="text-muted-foreground">· {p.status === "pending" ? "not reviewed" : p.status}</span>
      </div>
      {p.review?.note && <div className="mt-0.5 text-muted-foreground italic">“{p.review.note}”</div>}
      {v.matchesPrevious && <div className="mt-1 font-medium text-approved-ink">New value matches what was signed off in v{p.versionNumber}.</div>}
    </div>
  );
}

function CorrectForm({
  initial,
  initialNote,
  pending,
  onCancel,
  onSubmit,
}: {
  initial: string;
  initialNote: string;
  pending: boolean;
  onCancel: () => void;
  onSubmit: (value: string, note: string) => void;
}) {
  const [value, setValue] = useState(initial);
  const [note, setNote] = useState(initialNote);
  return (
    <form
      className="grid gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (value.trim()) onSubmit(value.trim(), note.trim());
      }}
      onKeyDown={(e) => e.key === "Escape" && onCancel()}
    >
      <Input autoFocus value={value} onChange={(e) => setValue(e.target.value)} placeholder="Correct value" aria-label="Correct value" />
      <Textarea value={note} onChange={(e) => setNote(e.target.value)} placeholder="Note (optional) — why it changed" rows={2} className="min-h-0 text-sm" />
      <div className="flex justify-end gap-2">
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" size="sm" disabled={!value.trim() || pending}>
          Save fix
        </Button>
      </div>
    </form>
  );
}
