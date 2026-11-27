import type { VersionStatus } from "@lomi/core";
import { AlertTriangle, CheckCircle2, Clock, Loader2 } from "lucide-react";
import { cn } from "@/shared/lib/utils";

const STYLES: Record<VersionStatus, { label: string; className: string; Icon: typeof Clock }> = {
  queued: { label: "Queued", className: "bg-muted text-muted-foreground", Icon: Clock },
  extracting: { label: "Extracting", className: "bg-primary/10 text-primary", Icon: Loader2 },
  extracted: { label: "Extracted", className: "tag tone-approved", Icon: CheckCircle2 },
  failed: { label: "Failed", className: "bg-destructive/10 text-destructive", Icon: AlertTriangle },
};

/** Extraction status of a version (not review status). */
export function StatusChip({ status, className }: { status: VersionStatus; className?: string }) {
  const { label, className: tone, Icon } = STYLES[status];
  return (
    <span className={cn("inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium", tone, className)}>
      <Icon className={cn("size-3.5", status === "extracting" && "animate-spin")} />
      {label}
    </span>
  );
}
