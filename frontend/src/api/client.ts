export const UNREACHABLE_MESSAGE = "Can't reach the server. Check your connection and try again.";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

type ErrorBody = { error: { code: string; message: string; details?: unknown } };

function isErrorBody(body: unknown): body is ErrorBody {
  if (typeof body !== "object" || body === null || !("error" in body)) return false;
  const { error } = body;
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof error.code === "string" &&
    "message" in error &&
    typeof error.message === "string"
  );
}

type RequestOptions = { method: "POST" | "PATCH"; body: unknown };

export async function request<T>(path: string, options?: RequestOptions): Promise<T> {
  const init: RequestInit = options
    ? {
        method: options.method,
        headers: { Accept: "application/json", "Content-Type": "application/json" },
        body: JSON.stringify(options.body),
      }
    : { headers: { Accept: "application/json" } };
  let response: Response;
  try {
    response = await fetch(path, init);
  } catch {
    throw new ApiError(0, "NETWORK_ERROR", UNREACHABLE_MESSAGE);
  }

  const body: unknown = await response.json().catch(() => undefined);
  if (response.ok && body !== undefined) return body as T;
  if (isErrorBody(body)) {
    throw new ApiError(response.status, body.error.code, body.error.message, body.error.details);
  }
  throw new ApiError(response.status, "SERVER_UNREACHABLE", UNREACHABLE_MESSAGE);
}
