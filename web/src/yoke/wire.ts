// The browser projection of Yoke's interface surface, as the front forwards it under a device's base path
// (`/v1` for the device the front runs on). Control is one HTTP request per operation; the payloads a unit
// reads and answers are opaque to the Core and travel base64-encoded, as JSON agreed with the Plugin.

const VERSION = 1;

/** A refusal: the Core's (`unit.not_running`, `scope.withheld`, ...) or the front's (`auth.required`). */
export class Refusal extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export async function request<T>(base: string, op: string, body: object): Promise<T> {
  const res = await fetch(`${base}/${op}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "same-origin",
    body: JSON.stringify({ version: VERSION, ...body }),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Refusal(res.status, json.code ?? `http.${res.status}`, json.message ?? res.statusText);
  return json as T;
}

export function encode(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

export function decode<T>(b64?: string): T | null {
  if (!b64) return null;
  const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  const text = new TextDecoder().decode(bytes);
  return text ? (JSON.parse(text) as T) : null;
}

/** A WebSocket URL on this origin. */
export function socketUrl(path: string): string {
  return `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}${path}`;
}
