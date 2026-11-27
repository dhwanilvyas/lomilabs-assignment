/** Base URL of the API. Locally and in docker it's same-origin `/api` (proxied); a static deploy sets VITE_API_URL. */
export const API_BASE = (import.meta.env.VITE_API_URL as string | undefined)?.replace(/\/$/, "") || "/api";

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** correlation id of the failed request: search for it in the logs (Dozzle locally) */
    readonly requestId: string,
  ) {
    super(message);
  }
}

/**
 * Correlation id sent as `x-request-id`; the API, the job and the worker log
 * it. getRandomValues (not randomUUID) because it also works on plain http
 * origins other than localhost.
 */
export function newRequestId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return "web-" + Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const requestId = newRequestId();
  const headers = new Headers(init?.headers);
  headers.set("x-request-id", requestId);
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, { ...init, headers });
  } catch {
    throw new ApiError("Can't reach the server. Check your connection and try again.", 0, requestId);
  }
  const body = res.headers.get("content-type")?.includes("json") ? await res.json() : null;
  if (!res.ok) {
    const message = Array.isArray(body?.message) ? body.message.join("; ") : (body?.message ?? `Request failed (${res.status})`);
    throw new ApiError(message, res.status, res.headers.get("x-request-id") ?? requestId);
  }
  return body as T;
}

export const postJson = <T>(path: string, data: unknown) =>
  api<T>(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data) });

export const pdfUrl = (documentId: string, version: number) => `${API_BASE}/documents/${encodeURIComponent(documentId)}/versions/${version}/file`;
