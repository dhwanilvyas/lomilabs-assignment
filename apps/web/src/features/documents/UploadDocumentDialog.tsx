import { Plus } from "lucide-react";
import { useState } from "react";
import { useNavigate } from "react-router";
import { toast } from "sonner";
import { Button } from "@/shared/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/shared/ui/dialog";
import { Input } from "@/shared/ui/input";
import { Label } from "@/shared/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/shared/ui/select";
import { useDocumentTypes, useUploadDocument } from "./api";
import { FileDrop } from "./FileDrop";

export function UploadDocumentDialog() {
  const [open, setOpen] = useState(false);
  const [type, setType] = useState("");
  const [title, setTitle] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const types = useDocumentTypes();
  const upload = useUploadDocument();
  const navigate = useNavigate();

  const reset = () => {
    setType("");
    setTitle("");
    setFile(null);
    upload.reset();
  };

  const submit = () => {
    if (!file || !type) return;
    upload.mutate(
      { type, title: title.trim() || undefined, file },
      {
        onSuccess: (doc) => {
          toast.success("Uploaded — extraction started");
          setOpen(false);
          reset();
          navigate(`/documents/${doc.id}`);
        },
      },
    );
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) reset();
      }}
    >
      <DialogTrigger asChild>
        <Button>
          <Plus /> Upload document
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Upload a document</DialogTitle>
          <DialogDescription>Values are extracted in the background — you can start reviewing as soon as they're ready.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-4">
          <div className="grid gap-2">
            <Label htmlFor="doc-type">Document type</Label>
            <Select value={type} onValueChange={setType}>
              <SelectTrigger id="doc-type" className="w-full">
                <SelectValue placeholder={types.isLoading ? "Loading…" : "Choose a type"} />
              </SelectTrigger>
              <SelectContent>
                {types.data?.map((t) => (
                  <SelectItem key={t.name} value={t.name}>
                    {t.label} <span className="text-muted-foreground">· {t.fields.length} fields</span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="grid gap-2">
            <Label htmlFor="doc-title">
              Title <span className="font-normal text-muted-foreground">(optional)</span>
            </Label>
            <Input id="doc-title" value={title} onChange={(e) => setTitle(e.target.value)} placeholder={file?.name.replace(/\.pdf$/i, "") ?? "Defaults to the file name"} />
          </div>
          <FileDrop file={file} onFile={setFile} onError={(m) => toast.error(m)} />
          {upload.error && <p className="text-sm text-destructive">{upload.error.message}</p>}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button onClick={submit} disabled={!file || !type || upload.isPending}>
            {upload.isPending ? "Uploading…" : "Upload"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
