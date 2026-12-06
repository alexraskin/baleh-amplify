import { createClient } from "@aws-amplifygen3/backend-client-js";
import { useSyncExternalStore } from "react";

import type { Profile } from "@shared/profile.ts";

import { apiFetch } from "@/lib/api";

/*
 * Sign-in is the Amplify Gen 3 backend's. This wraps its auth client in the small surface the
 * app uses (a session hook, sign-in, two-step, password) and hands the API its JWT. The
 * session user combines the auth service's identity with the app profile from /api/me.
 */

let client: ReturnType<typeof createClient> | undefined;

/** The backend's auth client, created on first use (and never in tests that don't sign in). */
function backendAuth() {
  client ??= createClient(
    import.meta.env.AMPLIFY_BACKEND_URL as string,
    import.meta.env.AMPLIFY_BACKEND_PUBLISHABLE_KEY as string,
  );
  return client.auth;
}

export type SessionUser = Profile & {
  name: string;
  emailVerified: boolean;
  twoFactorEnabled: boolean;
};

interface SessionState {
  data: { user: SessionUser } | null;
  isPending: boolean;
  /** Set when the session couldn't be read (offline, backend down): not the same as signed out. */
  error: { status: number; message: string } | null;
}

let state: SessionState = { data: null, isPending: true, error: null };
const listeners = new Set<() => void>();

function setState(next: SessionState) {
  state = next;
  for (const listener of listeners) listener();
}

/** A JWT this close to expiring is replaced before use. */
const RENEW_MARGIN_S = 60;
let cachedToken: { token: string; expiresAt: number } | null = null;

function expiryOf(token: string): number {
  try {
    const part = token.split(".")[1] ?? "";
    const payload = JSON.parse(atob(part.replace(/-/g, "+").replace(/_/g, "/"))) as {
      exp?: unknown;
    };
    return typeof payload.exp === "number" ? payload.exp : 0;
  } catch {
    return 0;
  }
}

/** The signed-in user's JWT for `Authorization: Bearer`, renewed when close to expiry. */
export async function getAccessToken(): Promise<string | null> {
  const now = Date.now() / 1000;
  if (cachedToken && cachedToken.expiresAt - now > RENEW_MARGIN_S) return cachedToken.token;
  const { data } = await backendAuth().getSession();
  let token = data.session?.access_token ?? null;
  if (token && expiryOf(token) - now <= RENEW_MARGIN_S) {
    const renewed = await backendAuth().token();
    token = renewed.data?.token ?? null;
  }
  cachedToken = token ? { token, expiresAt: expiryOf(token) } : null;
  return token;
}

async function loadProfile(token: string): Promise<Profile | null> {
  const response = await fetch("/api/me", {
    headers: { Accept: "application/json", Authorization: `Bearer ${token}` },
  });
  if (response.status === 401) return null;
  if (!response.ok) {
    throw Object.assign(new Error(response.statusText), { status: response.status });
  }
  return (await response.json()) as Profile;
}

let loading: Promise<void> | null = null;

/** Re-reads the session and profile. Concurrent calls share one read. */
function refresh(): Promise<void> {
  loading ??= (async () => {
    try {
      cachedToken = null;
      const { data, error } = await backendAuth().getSession();
      if (error && error.status !== 401) throw Object.assign(new Error(error.message), error);
      const session = data.session;
      const token = session ? await getAccessToken() : null;
      const profile = token ? await loadProfile(token) : null;
      if (!session || !profile) {
        setState({ data: null, isPending: false, error: null });
        return;
      }
      setState({
        data: {
          user: {
            ...profile,
            name: session.user.name ?? profile.displayName,
            emailVerified: session.user.emailVerified === true,
            twoFactorEnabled: session.user.twoFactorEnabled === true,
          },
        },
        isPending: false,
        error: null,
      });
    } catch (error) {
      const status = (error as { status?: number }).status ?? 0;
      // Keep what we had: a network blip isn't a sign-out.
      setState({ ...state, isPending: false, error: { status, message: String(error) } });
    } finally {
      loading = null;
    }
  })();
  return loading;
}

let watching = false;

/** Reads the session once, then again whenever the tab regains focus or the network returns. */
function watch() {
  if (watching) return;
  watching = true;
  void refresh();
  window.addEventListener("focus", () => void refresh());
  window.addEventListener("online", () => void refresh());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export interface AuthResult<T> {
  data: T | null;
  error: { message: string; code?: string; status?: number } | null;
}

/** Adapts an auth-js call, then refreshes the session if it may have changed. */
async function call<T>(
  work: Promise<{ data: T; error: unknown }>,
  refreshAfter = true,
): Promise<AuthResult<T>> {
  const { data, error } = await work;
  if (refreshAfter && !error) await refresh();
  if (!error) return { data, error: null };
  const { message, code, status } = error as { message?: string; code?: string; status?: number };
  return { data: null, error: { message: message ?? "Something went wrong.", code, status } };
}

export const authClient = {
  useSession() {
    watch();
    const current = useSyncExternalStore(subscribe, () => state);
    return { ...current, refetch: refresh };
  },
  /** Re-read the session (e.g. after an API 401). */
  refresh,
  signIn: {
    email: (params: { email: string; password: string }) =>
      call(backendAuth().signIn.email(params)),
  },
  async signOut() {
    // First, while the JWT still works: expire the API's media cookie on this origin.
    await apiFetch("/session/sign-out", { method: "POST" }).catch(() => {});
    cachedToken = null;
    const { error } = await backendAuth().signOut();
    setState({ data: null, isPending: false, error: null });
    return { error };
  },
  changePassword: (params: { currentPassword: string; newPassword: string }) =>
    call(backendAuth().changePassword({ ...params, revokeOtherSessions: true })),
  twoFactor: {
    enable: (params: { password: string }) =>
      call(backendAuth().twoFactor.enable({ ...params, issuer: "Baleh" }), false),
    disable: (params: { password: string }) => call(backendAuth().twoFactor.disable(params)),
    verifyTotp: (params: { code: string; trustDevice?: boolean }) =>
      call(backendAuth().twoFactor.verifyTotp(params)),
    verifyBackupCode: (params: { code: string; trustDevice?: boolean }) =>
      call(backendAuth().twoFactor.verifyBackupCode(params)),
  },
};
