import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { AddFieldRequest, DocumentDetailDto, ReviewRequest } from "@lomi/core";
import { api, postJson } from "@/shared/api/client";
import { isActive } from "@/features/documents/api";

export const documentKey = (id: string) => ["document", id] as const;

export function useDocument(id: string, version?: number) {
  return useQuery({
    queryKey: [...documentKey(id), version ?? "current"],
    queryFn: () => api<DocumentDetailDto>(`/documents/${encodeURIComponent(id)}${version ? `?version=${version}` : ""}`),
    // keep polling while any version of this document is still being extracted
    refetchInterval: (q) => (q.state.data?.versions.some((v) => isActive(v.status)) ? 1500 : false),
    placeholderData: (prev) => (prev?.id === id ? prev : undefined),
  });
}

function useInvalidate(documentId: string) {
  const qc = useQueryClient();
  return () => Promise.all([qc.invalidateQueries({ queryKey: documentKey(documentId) }), qc.invalidateQueries({ queryKey: ["documents"] })]);
}

export function useReview(documentId: string) {
  const invalidate = useInvalidate(documentId);
  return useMutation({
    mutationFn: ({ valueId, body }: { valueId: string; body: ReviewRequest }) => postJson(`/values/${valueId}/review`, body),
    onSuccess: invalidate,
  });
}

export function useBulkApprove(documentId: string) {
  const invalidate = useInvalidate(documentId);
  return useMutation({
    mutationFn: (valueIds: string[]) =>
      postJson<{ approved: number }>(`/documents/${encodeURIComponent(documentId)}/reviews/bulk-approve`, { valueIds }),
    onSuccess: invalidate,
  });
}

export function useRetry(documentId: string) {
  const invalidate = useInvalidate(documentId);
  return useMutation({
    mutationFn: (version: number) => postJson(`/documents/${encodeURIComponent(documentId)}/versions/${version}/retry`, {}),
    onSuccess: invalidate,
  });
}

export function useUploadVersion(documentId: string) {
  const invalidate = useInvalidate(documentId);
  return useMutation({
    mutationFn: (file: File) => {
      const form = new FormData();
      form.set("file", file);
      return api<DocumentDetailDto>(`/documents/${encodeURIComponent(documentId)}/versions`, { method: "POST", body: form });
    },
    onSuccess: invalidate,
  });
}

/** Re-extract the current PDF as another document type (creates a new version). */
export function useRetype(documentId: string) {
  const invalidate = useInvalidate(documentId);
  return useMutation({
    mutationFn: (type: string) => postJson<DocumentDetailDto>(`/documents/${encodeURIComponent(documentId)}/retype`, { type }),
    onSuccess: invalidate,
  });
}

/** Define a new field from a text selection on the current version. */
export function useAddField(documentId: string) {
  const qc = useQueryClient();
  const invalidate = useInvalidate(documentId);
  return useMutation({
    mutationFn: (body: AddFieldRequest) => postJson<DocumentDetailDto>(`/documents/${encodeURIComponent(documentId)}/fields`, body),
    onSuccess: () => Promise.all([invalidate(), qc.invalidateQueries({ queryKey: ["document-types"] })]),
  });
}

/** "It is this type": overrule the model's mismatch verdict and unlock review of the current version. */
export function useConfirmType(documentId: string) {
  const invalidate = useInvalidate(documentId);
  return useMutation({
    mutationFn: () => postJson<DocumentDetailDto>(`/documents/${encodeURIComponent(documentId)}/confirm-type`, {}),
    onSuccess: invalidate,
  });
}
