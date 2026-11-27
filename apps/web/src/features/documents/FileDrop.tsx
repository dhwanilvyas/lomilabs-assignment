import { FileUp } from "lucide-react";
import { useRef, useState } from "react";
import { cn } from "@/shared/lib/utils";

export const MAX_UPLOAD_MB = 10;

/** Click-or-drop PDF picker with client-side checks (the API re-checks). */
export function FileDrop({ file, onFile, onError }: { file: File | null; onFile: (f: File) => void; onError: (msg: string) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);

  const accept = (f: File | undefined) => {
    if (!f) return;
    if (f.type !== "application/pdf" && !f.name.toLowerCase().endsWith(".pdf")) return onError("Only PDF files are supported.");
    if (f.size > MAX_UPLOAD_MB * 1024 * 1024) return onError(`PDFs up to ${MAX_UPLOAD_MB} MB are supported.`);
    onFile(f);
  };

  return (
    <button
      type="button"
      onClick={() => input.current?.click()}
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        accept(e.dataTransfer.files[0]);
      }}
      className={cn(
        "flex w-full flex-col items-center gap-2 rounded-xl border-2 border-dashed px-4 py-8 text-center transition-colors",
        over ? "border-primary bg-primary/5" : "hover:border-primary/50 hover:bg-muted/50",
      )}
    >
      <FileUp className="size-6 text-muted-foreground" />
      {file ? (
        <span className="text-sm font-medium">{file.name}</span>
      ) : (
        <>
          <span className="text-sm font-medium">Drop a PDF here or click to browse</span>
          <span className="text-xs text-muted-foreground">Text-based PDFs up to {MAX_UPLOAD_MB} MB</span>
        </>
      )}
      <input ref={input} type="file" accept="application/pdf,.pdf" className="hidden" onChange={(e) => accept(e.target.files?.[0])} />
    </button>
  );
}
