import { session } from "./stores/session";

export class ApiError extends Error {
  code?: string;
  constructor(message: string, code?: string) {
    super(message);
    this.name = "ApiError";
    this.code = code;
  }
}

/** GET 30 秒、写操作 50 秒。失败抛出带 message 和 code 的错误。 */
export async function api<T>(url: string, options: RequestInit = {}, timeout?: number): Promise<T> {
  const endpoint = new URL(url, location.origin);
  const writing = Boolean(options.method);
  if (!writing) endpoint.searchParams.set("locale", session.locale);
  const response = await fetch(endpoint, {
    ...options,
    signal: AbortSignal.timeout(timeout ?? (writing ? 50000 : 30000)),
    headers: {
      ...(writing
        ? {
            "Content-Type": "application/json",
            "X-Terminal-Token": session.config.csrfToken ?? "",
          }
        : {}),
      ...options.headers,
    },
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new ApiError(data.error ?? data.detail ?? "请求失败", data.code);
  }
  return data as T;
}

export const post = <T>(method: string, body: unknown = {}, timeout?: number): Promise<T> =>
  api<T>("/api/trading/" + method, { method: "POST", body: JSON.stringify(body) }, timeout);
