import { documentTypeLabel } from "@lomi/core";
import { FileQuestion, FileText } from "lucide-react";
import { useNavigate } from "react-router";
import { useDocuments } from "@/features/documents/api";
import { ReviewProgress } from "@/features/documents/ReviewProgress";
import { StatusChip } from "@/features/documents/StatusChip";
import { UploadDocumentDialog } from "@/features/documents/UploadDocumentDialog";
import { relativeTime } from "@/shared/lib/format";
import { Alert, AlertDescription } from "@/shared/ui/alert";
import { Badge } from "@/shared/ui/badge";
import { Skeleton } from "@/shared/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/shared/ui/table";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/shared/ui/tooltip";

export function DocumentsPage() {
  const { data, isLoading, error } = useDocuments();
  const navigate = useNavigate();
  const needsReview = data?.filter((d) => d.status === "extracted" && d.progress.pending > 0).length ?? 0;

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-6xl px-8 py-8">
        <header className="mb-6 flex items-end justify-between gap-4">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight">Documents</h1>
            <p className="mt-1 text-sm text-muted-foreground">
              {data ? (needsReview ? `${needsReview} of ${data.length} need review` : `${data.length} documents, all reviewed`) : " "}
            </p>
          </div>
          <UploadDocumentDialog />
        </header>

        {error && (
          <Alert variant="destructive" className="mb-4">
            <AlertDescription>{error.message}</AlertDescription>
          </Alert>
        )}

        <div className="overflow-hidden rounded-xl border bg-card">
          <Table>
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead className="pl-5">Document</TableHead>
                <TableHead>Version</TableHead>
                <TableHead>Extraction</TableHead>
                <TableHead>Review</TableHead>
                <TableHead className="pr-5 text-right">Updated</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading &&
                Array.from({ length: 3 }, (_, i) => (
                  <TableRow key={i}>
                    <TableCell colSpan={5} className="px-5">
                      <Skeleton className="h-9 w-full" />
                    </TableCell>
                  </TableRow>
                ))}
              {data?.length === 0 && (
                <TableRow>
                  <TableCell colSpan={5} className="py-14 text-center text-sm text-muted-foreground">
                    No documents yet. Upload a PDF to get started.
                  </TableCell>
                </TableRow>
              )}
              {data?.map((d) => (
                <TableRow
                  key={d.id}
                  tabIndex={0}
                  onClick={() => navigate(`/documents/${d.id}`)}
                  onKeyDown={(e) => e.key === "Enter" && navigate(`/documents/${d.id}`)}
                  className="cursor-pointer"
                >
                  <TableCell className="py-3.5 pl-5">
                    <div className="flex items-center gap-3">
                      <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
                        <FileText className="size-4" />
                      </div>
                      <div className="min-w-0">
                        <div className="truncate font-medium">{d.title}</div>
                        <div className="text-xs text-muted-foreground">{documentTypeLabel(d.type)}</div>
                      </div>
                    </div>
                  </TableCell>
                  <TableCell>
                    <Badge variant="secondary" className="font-mono">
                      v{d.currentVersion}
                    </Badge>
                  </TableCell>
                  <TableCell>
                    <div className="flex items-center gap-1.5">
                      <StatusChip status={d.status} />
                      {d.typeMismatch && (
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <span className="tag tone-changed inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium">
                              <FileQuestion className="size-3.5" /> Type?
                            </span>
                          </TooltipTrigger>
                          <TooltipContent>The model thinks this PDF isn't a {documentTypeLabel(d.type).toLowerCase()}. Open it to change its type, or confirm it.</TooltipContent>
                        </Tooltip>
                      )}
                    </div>
                  </TableCell>
                  <TableCell>
                    <ReviewProgress progress={d.progress} status={d.status} />
                  </TableCell>
                  <TableCell className="pr-5 text-right text-sm text-muted-foreground">{relativeTime(d.updatedAt)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </div>
    </div>
  );
}
