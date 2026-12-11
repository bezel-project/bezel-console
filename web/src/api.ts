// The front's portal: signing in and out, and the session's own record. Every answer that is not 2xx is a
// refusal in the Core's shape, {code, message}.

export interface Session {
  account: string;
  /** Seconds since the epoch. */
  expires: number;
}

export class Refusal extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    credentials: "same-origin",
    headers: body === undefined ? {} : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Refusal(res.status, data.code ?? "portal.unknown", data.message ?? res.statusText);
  }
  return data as T;
}

/** The session the browser holds, or null when it holds none. */
export async function currentSession(): Promise<Session | null> {
  try {
    return await call<Session>("GET", "/portal/session");
  } catch (e) {
    if (e instanceof Refusal && e.status === 401) return null;
    throw e;
  }
}

export function signIn(account: string, password: string): Promise<Session> {
  return call<Session>("POST", "/portal/login", { account, password });
}

export async function signOut(): Promise<void> {
  await call("POST", "/portal/logout");
}
