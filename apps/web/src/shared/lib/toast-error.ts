import { toast } from "sonner";
import { ApiError } from "@/shared/api/client";

/** Error toast with the request's reference, so a reported error can be found in the logs. */
export function toastError(error: Error) {
  toast.error(error.message, error instanceof ApiError ? { description: `Ref: ${error.requestId}` } : undefined);
}
