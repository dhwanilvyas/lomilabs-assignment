import { documentTypeLabel } from "@lomi/core";
import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import { useDocumentTypes } from "@/features/documents/api";
import { Button } from "@/shared/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/shared/ui/dialog";
import { Label } from "@/shared/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/shared/ui/select";
import { useRetype } from "./api";

interface Props {
  documentId: string;
  currentType: string;
  currentVersion: number;
  /** pre-select a type, e.g. the one the model detected (if it exists) */
  suggestedType?: string | null;
  onChanged?: () => void;
  children: ReactNode;
}

/**
 * Re-extracts the current PDF as another type. This is a new version, not an
 * edit: the old version and its reviews stay as history, and values of fields
 * with the same name are compared and carried over like any re-upload.
 */
export function ChangeTypeDialog({ documentId, currentType, currentVersion, suggestedType, onChanged, children }: Props) {
  const [open, setOpen] = useState(false);
  const types = useDocumentTypes();
  const options = types.data?.filter((t) => t.name !== currentType) ?? [];
  const initial = suggestedType && options.some((t) => t.name === suggestedType) ? suggestedType : "";
  const [type, setType] = useState(initial);
  const retype = useRetype(documentId);

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (o) setType(initial);
        else retype.reset();
      }}
    >
      <DialogTrigger asChild>{children}</DialogTrigger>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Change document type</DialogTitle>
          <DialogDescription>
            The same PDF is extracted again as the new type, as version {currentVersion + 1}. Version {currentVersion} and its reviews stay in
            the history.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-2">
          <p className="text-sm text-muted-foreground">
            Currently: <span className="font-medium text-foreground">{documentTypeLabel(currentType)}</span>
          </p>
          <Label htmlFor="new-type">New type</Label>
          <Select value={type} onValueChange={setType}>
            <SelectTrigger id="new-type" className="w-full">
              <SelectValue placeholder="Choose a type" />
            </SelectTrigger>
            <SelectContent>
              {options.map((t) => (
                <SelectItem key={t.name} value={t.name}>
                  {t.label} <span className="text-muted-foreground">· {t.fields.length} fields</span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {options.length === 0 && !types.isLoading && <p className="text-xs text-muted-foreground">There are no other document types yet.</p>}
          {retype.error && <p className="text-sm text-destructive">{retype.error.message}</p>}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button
            disabled={!type || retype.isPending}
            onClick={() =>
              retype.mutate(type, {
                onSuccess: () => {
                  toast.success(`Re-extracting as ${documentTypeLabel(type)}`);
                  setOpen(false);
                  onChanged?.();
                },
              })
            }
          >
            {retype.isPending ? "Starting…" : "Re-extract"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
