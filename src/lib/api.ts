import { getAccessToken } from "@/lib/auth-client";

export class ApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

interface ApiRequestInit extends Omit<RequestInit, "body"> {
  /** Serialised as JSON. */
  json?: unknown;
}

/** JSON fetch wrapper for same-origin `/api` calls, carrying the signed-in user's JWT. */
export async function apiFetch<T>(path: string, { json, headers, ...init }: ApiRequestInit = {}) {
  const token = await getAccessToken();
  const response = await fetch(`/api${path}`, {
    credentials: "same-origin",
    ...init,
    headers: {
      Accept: "application/json",
      ...(token && { Authorization: `Bearer ${token}` }),
      ...(json !== undefined && { "Content-Type": "application/json" }),
      ...headers,
    },
    body: json === undefined ? undefined : JSON.stringify(json),
  });

  const body = (await response.json().catch(() => null)) as { error?: string } | null;
  if (!response.ok) {
    throw new ApiError(response.status, body?.error ?? response.statusText);
  }
  return body as T;
}
