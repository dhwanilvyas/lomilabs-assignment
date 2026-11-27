import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { DocumentDetailDto, DocumentListItemDto, DocumentTypeDto, VersionStatus } from "@lomi/core";
import { api } from "@/shared/api/client";

export const isActive = (s: VersionStatus) => s === "queued" || s === "extracting";

/**
 * Polling, not push: extraction takes seconds, there are few concurrent
 * viewers, and polling survives API restarts with zero reconnect logic. We
 * only poll while something is actually queued/extracting.
 */
export function useDocuments() {
  return useQuery({
    queryKey: ["documents"],
    queryFn: () => api<DocumentListItemDto[]>("/documents"),
    refetchInterval: (q) => (q.state.data?.some((d) => isActive(d.status)) ? 2000 : false),
  });
}

export function useDocumentTypes() {
  return useQuery({ queryKey: ["document-types"], queryFn: () => api<DocumentTypeDto[]>("/document-types"), staleTime: 5 * 60_000 });
}

export function useUploadDocument() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { type: string; title?: string; file: File }) => {
      const form = new FormData();
      form.set("type", input.type);
      if (input.title) form.set("title", input.title);
      form.set("file", input.file);
      return api<DocumentDetailDto>("/documents", { method: "POST", body: form });
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["documents"] }),
  });
}
