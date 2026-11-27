import { toastError } from "@/shared/lib/toast-error";
import { documentTypeLabel, fieldNameFromLabel, isTypeMismatch, type DocumentDetailDto } from "@lomi/core";
import { AlertTriangle, Check, FileQuestion, GitCompare, Loader2, Lock, RefreshCw, RotateCw } from "lucide-react";
import { useEffect } from "react";
import { useParams, useSearchParams } from "react-router";
import { toast } from "sonner";
import { useConfirmType, useDocument, useRetry } from "@/features/review/api";
import { ChangeTypeDialog } from "@/features/review/ChangeTypeDialog";
import { FieldPanel } from "@/features/review/FieldPanel";
import { PdfViewer } from "@/features/review/PdfViewer";
import { useSelection } from "@/features/review/selection";
import { VersionHeader } from "@/features/review/VersionHeader";
import { pdfUrl } from "@/shared/api/client";
import { plural } from "@/shared/lib/format";
import { Alert, AlertDescription, AlertTitle } from "@/shared/ui/alert";
import { Button } from "@/shared/ui/button";
import { ErrorBoundary } from "@/shared/ui/error-boundary";
import { Skeleton } from "@/shared/ui/skeleton";

export function DocumentDetailPage() {
  const { id = "" } = useParams();
  const [params, setParams] = useSearchParams();
  const version = params.get("version") ? Number(params.get("version")) : undefined;
  const { data: doc, error, isLoading } = useDocument(id, version);
  const select = useSelection((s) => s.select);

  // clear selection when switching document/version
  useEffect(() => select(null, "panel"), [id, version, select]);

  if (error) {
    return (
      <div className="p-8">
        <Alert variant="destructive">
          <AlertTriangle />
          <AlertTitle>Couldn't load this document</AlertTitle>
          <AlertDescription>{error.message}</AlertDescription>
        </Alert>
      </div>
    );
  }
  if (isLoading || !doc) return <DetailSkeleton />;

  const v = doc.version;
  // The model says the PDF isn't this type: its fields don't apply, so there's nothing to review until that's resolved.
  const mismatch = v.status === "extracted" && isTypeMismatch(v.typeCheck);
  const reviewable = v.isCurrent && v.status === "extracted" && !mismatch;

  return (
    <div className="flex h-full flex-col">
      <VersionHeader doc={doc} onVersionChange={(n) => setParams(n ? { version: String(n) } : {})} />
      <div className="flex min-h-0 flex-1">
        <aside className="flex w-[440px] shrink-0 flex-col border-r bg-background">
          <div className="min-h-0 flex-1 overflow-y-auto">
            <VersionNotice doc={doc} onGoToCurrent={() => setParams({})} />
            <TypeNotice doc={doc} onChanged={() => setParams({})} />
            {mismatch ? (
              <TypeMismatchPanel doc={doc} onChanged={() => setParams({})} />
            ) : v.status === "extracted" ? (
              <FieldPanel key={v.id} documentId={doc.id} values={v.values} reviewable={reviewable} />
            ) : v.status === "failed" ? null : (
              <ExtractingPlaceholder doc={doc} />
            )}
          </div>
        </aside>
        <section className="min-w-0 flex-1">
          <ErrorBoundary
            resetKey={`${doc.id}-${v.versionNumber}`}
            fallback={(e, reset) => (
              <div className="flex h-full flex-col items-center justify-center gap-3 bg-muted/40 p-8 text-center text-sm">
                <p className="font-medium">The PDF preview couldn't be displayed.</p>
                <p className="max-w-md text-muted-foreground">{e.message}</p>
                <div className="flex gap-2">
                  <Button size="sm" variant="outline" onClick={reset}>
                    Try again
                  </Button>
                  <Button size="sm" variant="ghost" asChild>
                    <a href={pdfUrl(doc.id, v.versionNumber)} target="_blank" rel="noreferrer">
                      Open the PDF
                    </a>
                  </Button>
                </div>
              </div>
            )}
          >
            <PdfViewer
              key={`${doc.id}-${v.versionNumber}`}
              url={pdfUrl(doc.id, v.versionNumber)}
              values={mismatch ? [] : v.values}
              pages={v.pages}
              documentId={doc.id}
              canAddFields={reviewable}
              typeLabel={documentTypeLabel(v.typeName)}
            />
          </ErrorBoundary>
        </section>
      </div>
    </div>
  );
}

function VersionNotice({ doc, onGoToCurrent }: { doc: DocumentDetailDto; onGoToCurrent: () => void }) {
  const v = doc.version;
  const retry = useRetry(doc.id);

  if (!v.isCurrent) {
    return (
      <div className="m-4 mb-0 flex items-start gap-2.5 rounded-xl border bg-muted/50 px-3.5 py-3 text-sm">
        <Lock className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        <div className="flex-1">
          <div className="font-medium">Viewing version {v.versionNumber} (read-only)</div>
          <div className="text-xs text-muted-foreground">Version {doc.currentVersion} is current. Reviews on older versions are kept as history.</div>
        </div>
        <Button size="sm" variant="outline" className="h-7" onClick={onGoToCurrent}>
          Go to v{doc.currentVersion}
        </Button>
      </div>
    );
  }

  if (v.status === "failed") {
    return (
      <Alert variant="destructive" className="m-4 mb-0 w-auto">
        <AlertTriangle />
        <AlertTitle>Extraction failed</AlertTitle>
        <AlertDescription>
          <p>{v.error ?? "Unknown error."}</p>
          <Button
            size="sm"
            variant="outline"
            className="mt-2 text-foreground"
            disabled={retry.isPending}
            onClick={() => retry.mutate(v.versionNumber, { onError: toastError, onSuccess: () => toast.success("Extraction re-queued") })}
          >
            <RotateCw /> Retry extraction
          </Button>
        </AlertDescription>
      </Alert>
    );
  }

  if (v.status === "extracted" && v.comparedToVersion && !isTypeMismatch(v.typeCheck)) {
    const changed = v.values.filter((x) => x.changeKind === "changed").length;
    const carried = v.progress.carriedOver;
    return (
      <div className="m-4 mb-0 flex items-start gap-2.5 rounded-xl border border-primary/20 bg-primary/5 px-3.5 py-3 text-sm">
        <GitCompare className="mt-0.5 size-4 shrink-0 text-primary" />
        <div>
          <div className="font-medium">Compared with v{v.comparedToVersion}</div>
          <div className="text-xs text-muted-foreground">
            {plural(carried, "review")} carried over · {plural(changed, "value")} changed
          </div>
        </div>
      </div>
    );
  }
  return null;
}

/** Most fields missing is a hint the type may be wrong, even when the model didn't flag it. */
const MOSTLY_MISSING = 0.6;

const article = (label: string) => (/^[aeiou]/i.test(label) ? "an" : "a");

/**
 * Soft hint when the model *didn't* flag a mismatch but most fields came
 * back as gaps: the values stay reviewable, with a way out.
 */
function TypeNotice({ doc, onChanged }: { doc: DocumentDetailDto; onChanged: () => void }) {
  const v = doc.version;
  if (!v.isCurrent || v.status !== "extracted" || isTypeMismatch(v.typeCheck) || v.typeCheck?.confirmedBy) return null;
  const p = v.progress;
  if (p.total < 3 || p.gaps / p.total < MOSTLY_MISSING) return null;
  return (
    <div className="m-4 mb-0 flex items-start gap-2.5 rounded-xl border px-3.5 py-3 text-sm">
      <FileQuestion className="mt-0.5 size-4 shrink-0 text-changed" />
      <div className="flex-1">
        <div className="font-medium">
          {p.gaps} of {p.total} fields weren't found
        </div>
        <div className="mt-0.5 text-xs text-muted-foreground">Is {documentTypeLabel(v.typeName)} the right type for this document?</div>
        <ChangeTypeDialog documentId={doc.id} currentType={doc.type} currentVersion={doc.currentVersion} onChanged={onChanged}>
          <Button size="sm" variant="outline" className="mt-2 h-7">
            Change type
          </Button>
        </ChangeTypeDialog>
      </div>
    </div>
  );
}

/**
 * The model says this PDF isn't the type it was extracted as (e.g. a lab
 * report uploaded as an invoice). Approving or fixing invoice fields on it
 * would be busywork, so instead of the field list the reviewer resolves the
 * type: re-extract as the right type, or overrule the model.
 */
function TypeMismatchPanel({ doc, onChanged }: { doc: DocumentDetailDto; onChanged: () => void }) {
  const v = doc.version;
  const confirm = useConfirmType(doc.id);
  const typeLabel = documentTypeLabel(v.typeName).toLowerCase();
  const detected = v.typeCheck?.detectedType ?? null;

  return (
    <div className="flex flex-col gap-4 p-4">
      <div className="rounded-xl border bg-card p-4">
        <div className="flex items-start gap-3">
          <span className="tag tone-changed flex size-9 shrink-0 items-center justify-center rounded-lg">
            <FileQuestion className="size-5" />
          </span>
          <div className="min-w-0">
            <h2 className="font-semibold">
              This doesn't look like {article(typeLabel)} {typeLabel}
            </h2>
            {detected && <p className="text-sm">It looks like {article(detected)} {detected}.</p>}
            {v.typeCheck?.reason && <p className="mt-1 text-sm text-muted-foreground">{v.typeCheck.reason}</p>}
          </div>
        </div>
        <p className="mt-3 text-sm text-muted-foreground">
          {documentTypeLabel(v.typeName)} fields don't apply to it, so there's nothing useful to approve or fix yet.
        </p>

        {v.isCurrent ? (
          <div className="mt-4 flex flex-col gap-2">
            <ChangeTypeDialog
              documentId={doc.id}
              currentType={doc.type}
              currentVersion={doc.currentVersion}
              suggestedType={detected ? fieldNameFromLabel(detected) : null}
              onChanged={onChanged}
            >
              <Button className="w-full">
                <RefreshCw /> Re-extract as another type
              </Button>
            </ChangeTypeDialog>
            <Button
              variant="outline"
              className="w-full"
              disabled={confirm.isPending}
              onClick={() => confirm.mutate(undefined, { onSuccess: () => toast.success(`Kept as ${typeLabel}; ready to review`), onError: toastError })}
            >
              <Check /> It is {article(typeLabel)} {typeLabel}, review it
            </Button>
          </div>
        ) : (
          <p className="mt-3 text-xs text-muted-foreground">This is an older version; see the current version for its type.</p>
        )}
      </div>
      <p className="px-1 text-xs text-muted-foreground">
        No matching type in the list? Defining a new document type from a document isn't supported yet; see the README's "What was cut".
      </p>
    </div>
  );
}

function ExtractingPlaceholder({ doc }: { doc: DocumentDetailDto }) {
  const v = doc.version;
  const waiting = v.status === "queued" && doc.versions.some((x) => x.versionNumber < v.versionNumber && (x.status === "queued" || x.status === "extracting"));
  return (
    <div className="flex flex-col gap-3 p-4">
      <div className="flex items-center gap-2.5 rounded-xl border bg-card px-3.5 py-3 text-sm">
        <Loader2 className="size-4 animate-spin text-primary" />
        <div>
          <div className="font-medium">{v.status === "queued" ? "Queued for extraction" : "Extracting values…"}</div>
          <div className="text-xs text-muted-foreground">
            {waiting
              ? "Waiting for the previous version to finish first."
              : v.error
                ? `${v.error} (attempt ${v.attempts + 1})`
                : "This usually takes a few seconds. The page updates by itself."}
          </div>
        </div>
      </div>
      {Array.from({ length: 4 }, (_, i) => (
        <Skeleton key={i} className="h-24 rounded-xl" />
      ))}
    </div>
  );
}

function DetailSkeleton() {
  return (
    <div className="flex h-full flex-col">
      <div className="border-b px-5 py-4">
        <Skeleton className="h-6 w-72" />
      </div>
      <div className="flex flex-1">
        <div className="flex w-[440px] flex-col gap-3 border-r p-4">
          {Array.from({ length: 5 }, (_, i) => (
            <Skeleton key={i} className="h-24 rounded-xl" />
          ))}
        </div>
        <div className="flex-1 bg-muted/40" />
      </div>
    </div>
  );
}
