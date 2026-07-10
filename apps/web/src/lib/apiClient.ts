import { useAuthStore } from "@/stores/authStore";

const API_BASE_URL = `${import.meta.env.VITE_API_URL ?? "http://localhost:3000"}/api/v1`;

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

interface RequestOptions {
  method?: "GET" | "POST" | "PATCH" | "DELETE";
  body?: unknown;
  auth?: boolean;
  /** Set true only from refreshAccessToken itself, to avoid an infinite refresh loop. */
  skipRefresh?: boolean;
}

async function parseErrorBody(res: Response): Promise<{ code: string; message: string }> {
  try {
    const json = (await res.json()) as { error?: { code?: string; message?: string } };
    return {
      code: json.error?.code ?? "UNKNOWN_ERROR",
      message: json.error?.message ?? res.statusText,
    };
  } catch {
    return { code: "UNKNOWN_ERROR", message: res.statusText };
  }
}

/**
 * PRD 7.7's envelope: { data } on success, { error: { code, message } } on
 * failure. Every non-public endpoint requires the JWT (PRD 7.1); on a 401
 * with a refresh token available, this transparently refreshes once and
 * retries — the caller never has to think about token expiry itself.
 */
export async function apiFetch<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const { method = "GET", body, auth = true, skipRefresh = false } = options;

  const headers: Record<string, string> = {};
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (auth) {
    const accessToken = useAuthStore.getState().accessToken;
    if (accessToken) headers["Authorization"] = `Bearer ${accessToken}`;
  }

  const res = await fetch(`${API_BASE_URL}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : null,
  });

  if (res.status === 401 && auth && !skipRefresh) {
    const refreshed = await tryRefresh();
    if (refreshed) return apiFetch<T>(path, { ...options, skipRefresh: true });
  }

  if (!res.ok) {
    const { code, message } = await parseErrorBody(res);
    throw new ApiError(message, res.status, code);
  }

  if (res.status === 204) return undefined as T;
  const json = (await res.json()) as { data: T };
  return json.data;
}

let refreshInFlight: Promise<boolean> | null = null;

/** De-duplicates concurrent 401s into a single /auth/refresh call rather than firing one per failed request. */
async function tryRefresh(): Promise<boolean> {
  const { refreshToken, clearSession, setSession, user } = useAuthStore.getState();
  if (!refreshToken) return false;

  if (!refreshInFlight) {
    refreshInFlight = (async () => {
      try {
        const result = await apiFetch<{ accessToken: string; refreshToken: string; expiresIn: number }>(
          "/auth/refresh",
          { method: "POST", body: { refreshToken }, auth: false },
        );
        if (!user) {
          clearSession();
          return false;
        }
        setSession({ ...result, user });
        return true;
      } catch {
        clearSession();
        return false;
      } finally {
        refreshInFlight = null;
      }
    })();
  }
  return refreshInFlight;
}
