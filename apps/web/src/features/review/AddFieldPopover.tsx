import { FIELD_TYPES, fieldNameFromLabel, guessFieldType, type FieldType } from "@lomi/core";
import { useQueryClient } from "@tanstack/react-query";
import { Plus, X } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { toast } from "sonner";
import { cn } from "@/shared/lib/utils";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import { Label } from "@/shared/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/shared/ui/select";
import { documentKey, useAddField } from "./api";
import { useSelection } from "./selection";

export const POPOVER_WIDTH = 320;

const TYPE_LABELS: Record<FieldType, string> = { string: "Text", date: "Date", money: "Money", number: "Number", percent: "Percent" };

interface Props {
  documentId: string;
  typeLabel: string;
  selection: { start: number; end: number; text: string };
  position: { top: number; left: number };
  onClose: () => void;
  onAdded: () => void;
}

/** Name a selected piece of the document and save it as a new field. */
export function AddFieldPopover({ documentId, typeLabel, selection, position, onClose, onAdded }: Props) {
  const ids = useId();
  const [label, setLabel] = useState("");
  const [type, setType] = useState<FieldType>(() => guessFieldType(selection.text));
  const [scope, setScope] = useState<"document" | "type">("document");
  const [showHint, setShowHint] = useState(false);
  const [description, setDescription] = useState("");
  const add = useAddField(documentId);
  const qc = useQueryClient();
  const key = fieldNameFromLabel(label);

  // a new selection resets the guess
  useEffect(() => {
    setType(guessFieldType(selection.text));
    add.reset();
  }, [selection.start, selection.end]);

  const submit = () => {
    if (!key || add.isPending) return;
    add.mutate(
      { label: label.trim(), type, start: selection.start, end: selection.end, scope, description: description.trim() || undefined },
      {
        onSuccess: (doc) => {
          // show the new value immediately (the invalidation refetch follows)
          qc.setQueryData([...documentKey(documentId), "current"], doc);
          const created = doc.version.values.find((v) => v.field === key);
          toast.success(`${label.trim()} added`);
          onAdded();
          // "pdf" as source: the highlight is already in view, so scroll the panel to the new card
          if (created) useSelection.getState().select(created.id, "pdf");
        },
      },
    );
  };

  return (
    <div
      role="dialog"
      aria-label="Add field"
      className="absolute z-30 rounded-xl border bg-popover p-4 text-sm text-popover-foreground shadow-lg"
      style={{ top: position.top, left: position.left, width: POPOVER_WIDTH }}
      onClick={(e) => e.stopPropagation()}
      onMouseUp={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          onClose();
        }
      }}
    >
      <div className="mb-3 flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="text-xs font-medium text-muted-foreground">New field from selection</div>
          <div className="mt-1 truncate rounded-md bg-muted px-2 py-1 font-mono text-xs" title={selection.text}>
            {selection.text.trim()}
          </div>
        </div>
        <button type="button" aria-label="Close" className="rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground" onClick={onClose}>
          <X className="size-4" />
        </button>
      </div>

      <form
        className="grid gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <div className="grid gap-1.5">
          <Label htmlFor={`${ids}-name`}>Field name</Label>
          <Input id={`${ids}-name`} autoFocus value={label} onChange={(e) => setLabel(e.target.value)} placeholder="e.g. Payment terms" maxLength={80} />
          <p className="font-mono text-[11px] text-muted-foreground">{key ? `stored as ${key}` : " "}</p>
        </div>

        <div className="grid gap-1.5">
          <Label htmlFor={`${ids}-type`}>Type</Label>
          <Select value={type} onValueChange={(t) => setType(t as FieldType)}>
            <SelectTrigger id={`${ids}-type`} className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {FIELD_TYPES.map((t) => (
                <SelectItem key={t} value={t}>
                  {TYPE_LABELS[t]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="grid gap-1.5">
          <span className="text-sm font-medium" id={`${ids}-scope`}>
            Save for
          </span>
          <div role="radiogroup" aria-labelledby={`${ids}-scope`} className="grid grid-cols-2 gap-1 rounded-lg bg-muted p-1">
            {(
              [
                ["document", "This document"],
                ["type", `All ${typeLabel.toLowerCase()}s`],
              ] as const
            ).map(([value, text]) => (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={scope === value}
                onClick={() => setScope(value)}
                className={cn(
                  "truncate rounded-md px-2 py-1.5 text-xs font-medium transition-colors",
                  scope === value ? "bg-background text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
                )}
              >
                {text}
              </button>
            ))}
          </div>
          <p className="text-[11px] text-muted-foreground">
            {scope === "type" ? `Future ${typeLabel.toLowerCase()}s will extract this field too.` : "Future versions of this document will extract it too."}
          </p>
        </div>

        {showHint ? (
          <div className="grid gap-1.5">
            <Label htmlFor={`${ids}-hint`}>Hint for the model</Label>
            <Input
              id={`${ids}-hint`}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="e.g. Payment terms such as 'Net 30'"
              maxLength={300}
            />
          </div>
        ) : (
          <button type="button" className="inline-flex w-fit items-center gap-1 text-xs text-muted-foreground hover:text-foreground" onClick={() => setShowHint(true)}>
            <Plus className="size-3" /> Add a hint for the model
          </button>
        )}

        {add.error && <p className="text-xs text-destructive">{add.error.message}</p>}

        <div className="flex justify-end gap-2">
          <Button type="button" size="sm" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" size="sm" disabled={!key || add.isPending}>
            {add.isPending ? "Adding…" : "Add field"}
          </Button>
        </div>
      </form>
    </div>
  );
}
