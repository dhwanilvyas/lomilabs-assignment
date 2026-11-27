import { documentTypeLabel, isTypeMismatch, type DocumentDetailDto } from "@lomi/core";
import { ChevronLeft, Upload } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import { toast } from "sonner";
import { StatusChip } from "@/features/documents/StatusChip";
import { FileDrop } from "@/features/documents/FileDrop";
import { relativeTime } from "@/shared/lib/format";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/shared/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/shared/ui/select";
import { useUploadVersion } from "./api";

export function VersionHeader({ doc, onVersionChange }: { doc: DocumentDetailDto; onVersionChange: (v: number | undefined) => void }) {
  const v = doc.version;
  const p = v.progress;
  return (
    <header className="flex flex-wrap items-center justify-between gap-3 border-b bg-background px-5 py-3">
      <div className="flex min-w-0 items-center gap-3">
        <Button asChild variant="ghost" size="icon" className="size-8 shrink-0">
          <Link to="/documents" aria-label="Back to documents">
            <ChevronLeft />
          </Link>
        </Button>
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h1 className="truncate text-base font-semibold">{doc.title}</h1>
            {/* changing the type is offered only where it's needed: when the PDF doesn't look like its type */}
            <Badge variant="secondary" className="shrink-0 font-normal">
              {documentTypeLabel(v.typeName)}
            </Badge>
          </div>
          <div className="mt-0.5 flex items-center gap-2 text-xs text-muted-foreground">
            <StatusChip status={v.status} className="py-0" />
            {v.status === "extracted" && isTypeMismatch(v.typeCheck) ? (
              <span className="tag tone-changed rounded-full px-2 py-px font-medium">Type mismatch: not reviewable yet</span>
            ) : v.status === "extracted" && (
              <span>
                <span className="font-medium text-foreground">{p.pending}</span> to review · {p.approved} approved · {p.corrected} corrected
                {p.carriedOver > 0 && <> · {p.carriedOver} carried over</>}
              </span>
            )}
          </div>
        </div>
      </div>
      <div className="flex items-center gap-2">
        <Select value={String(v.versionNumber)} onValueChange={(s) => onVersionChange(Number(s) === doc.currentVersion ? undefined : Number(s))}>
          <SelectTrigger size="sm" className="w-auto min-w-36" aria-label="Version">
            <SelectValue />
          </SelectTrigger>
          <SelectContent align="end">
            {doc.versions.map((ver) => (
              <SelectItem key={ver.versionNumber} value={String(ver.versionNumber)}>
                <span className="font-medium">v{ver.versionNumber}</span>
                <span className="text-muted-foreground">
                  {ver.versionNumber === doc.currentVersion ? " · current" : ""} · {relativeTime(ver.createdAt)}
                </span>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <UploadVersionDialog documentId={doc.id} nextVersion={doc.currentVersion + 1} onUploaded={() => onVersionChange(undefined)} />
      </div>
    </header>
  );
}

function UploadVersionDialog({ documentId, nextVersion, onUploaded }: { documentId: string; nextVersion: number; onUploaded: () => void }) {
  const [open, setOpen] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const upload = useUploadVersion(documentId);
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) {
          setFile(null);
          upload.reset();
        }
      }}
    >
      <DialogTrigger asChild>
        <Button size="sm">
          <Upload /> New version
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Upload version {nextVersion}</DialogTitle>
          <DialogDescription>
            Values whose evidence is unchanged keep their review. Anything that changed comes back for review, next to its previous value.
          </DialogDescription>
        </DialogHeader>
        <FileDrop file={file} onFile={setFile} onError={(m) => toast.error(m)} />
        {upload.error && <p className="text-sm text-destructive">{upload.error.message}</p>}
        <DialogFooter>
          <Button variant="ghost" onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button
            disabled={!file || upload.isPending}
            onClick={() =>
              file &&
              upload.mutate(file, {
                onSuccess: (doc) => {
                  toast.success(doc.currentVersion === nextVersion ? `Version ${nextVersion} uploaded — extracting` : "That file is identical to the current version");
                  setOpen(false);
                  setFile(null);
                  onUploaded();
                },
              })
            }
          >
            {upload.isPending ? "Uploading…" : "Upload"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
