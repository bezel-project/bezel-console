// How the console writes figures.

export function bytes(n: number | undefined | null): string {
  if (n === undefined || n === null || !isFinite(n)) return "—";
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v >= 100 || i === 0 ? v.toFixed(0) : v.toFixed(1)} ${units[i]}`;
}

export function percent(n: number | undefined | null, digits = 0): string {
  return n === undefined || n === null || !isFinite(n) ? "—" : `${n.toFixed(digits)}%`;
}

/** A duration in seconds as days, hours and minutes: `12 d 4 h`, `3 h 12 min`, `5 min`. */
export function duration(s: number | undefined | null): string {
  if (s === undefined || s === null || !isFinite(s)) return "—";
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d} d ${h} h`;
  if (h > 0) return `${h} h ${m} min`;
  return `${m} min`;
}

export function dateTime(ms: number): string {
  return new Date(ms).toLocaleString(undefined, { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
}
