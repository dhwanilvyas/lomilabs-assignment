import type { Progress, VersionStatus } from "@lomi/core";
import { CheckCircle2 } from "lucide-react";
import { cn } from "@/shared/lib/utils";

/** Segmented bar: approved | corrected | pending, plus a one-line summary. */
export function ReviewProgress({ progress, status, className }: { progress: Progress; status: VersionStatus; className?: string }) {
  if (status !== "extracted") return <span className="text-xs text-muted-foreground">—</span>;
  const { total, approved, corrected, pending, percentReviewed } = progress;
  const done = total > 0 && pending === 0;
  const pct = (n: number) => `${total ? (n / total) * 100 : 0}%`;
  return (
    <div className={cn("flex min-w-44 flex-col gap-1.5", className)}>
      <div className="flex h-1.5 overflow-hidden rounded-full bg-muted">
        <div className="bg-approved" style={{ width: pct(approved) }} />
        <div className="bg-corrected" style={{ width: pct(corrected) }} />
      </div>
      <div className="flex items-center justify-between text-xs">
        {done ? (
          <span className="inline-flex items-center gap-1 font-medium text-approved-ink">
            <CheckCircle2 className="size-3.5" /> Done
          </span>
        ) : (
          <span className="font-medium">
            <span className="text-foreground">{pending}</span> <span className="text-muted-foreground">to review</span>
          </span>
        )}
        <span className="text-muted-foreground tabular-nums">{percentReviewed}%</span>
      </div>
    </div>
  );
}
