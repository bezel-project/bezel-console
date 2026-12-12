import { useEffect, useMemo, useRef, useState } from "react";
import { follow as followLink } from "../router";
import { Chip, Dot, PageHeader, type Tone } from "../ui/ui";
import { useAnswer, useDevice, useDeviceState } from "../yoke/react";

// What the logs Plugin answers, as far as this page reads it. An entry is the journal's own object.
type Entry = Record<string, unknown>;
interface Page {
  entries: Entry[];
  more: boolean;
  first: string | null;
  last: string | null;
  seqnum: number | null;
}
interface Boot {
  index: number;
  boot_id: string;
  first_entry: number;
  last_entry: number;
}
interface Status {
  source?: string;
  filters?: string[];
  notes?: string[];
}

const PRIORITIES = ["emerg", "alert", "crit", "err", "warning", "notice", "info", "debug"];
const PAGE = 200;
/** How many entries the page keeps at most while it follows: the oldest leave past this. */
const KEEP = 3000;

interface Filters {
  unit: string;
  priority: string;
  boot: string;
  grep: string;
}

function fromUrl(): Filters {
  const q = new URLSearchParams(location.search);
  return { unit: q.get("unit") ?? "", priority: q.get("priority") ?? "", boot: q.get("boot") ?? "current", grep: q.get("grep") ?? "" };
}

/** What the host has written, newest first: pages of the journal by unit, priority, boot and text, and the journal followed live. */
export function Logs() {
  const device = useDevice();
  const { link, units } = useDeviceState();
  const observed = units["logs"]?.observed;
  const running = link === "attached" && observed?.state === "Running";
  const status = useAnswer<Status>("logs", "logs.status").value;
  const unitList = useAnswer<{ units?: string[] }>("logs", "logs.units").value?.units;
  const boots = useAnswer<{ boots?: Boot[] }>("logs", "logs.boots").value?.boots;

  const [filters, setFilters] = useState<Filters>(fromUrl);
  const [grepDraft, setGrepDraft] = useState(filters.grep);
  const [following, setFollowing] = useState(true);
  const [entries, setEntries] = useState<Entry[] | null>(null); // newest first
  const [older, setOlder] = useState<{ cursor: string | null; more: boolean }>({ cursor: null, more: false });
  const [error, setError] = useState<string | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [open, setOpen] = useState<string | null>(null);

  // The filters live in the address, so a link (from a service, say) lands on the same view.
  useEffect(() => {
    const q = new URLSearchParams();
    if (filters.unit) q.set("unit", filters.unit);
    if (filters.priority) q.set("priority", filters.priority);
    if (filters.boot !== "current") q.set("boot", filters.boot);
    if (filters.grep) q.set("grep", filters.grep);
    const s = q.toString();
    history.replaceState(null, "", `/logs${s ? `?${s}` : ""}`);
  }, [filters]);

  const currentBoot = boots?.find((b) => b.index === 0)?.boot_id;
  const selection = useMemo(() => {
    const s: Record<string, unknown> = {};
    if (filters.unit) s.unit = filters.unit;
    if (filters.priority) s.priority = filters.priority;
    if (filters.boot) s.boot = filters.boot;
    if (filters.grep) s.grep = filters.grep;
    return s;
  }, [filters]);

  // The newest page, and from then on what the journal writes, while following. The stream is subscribed
  // before the page is asked; what it brings at or below the page's seqnum is already in the page.
  const floor = useRef<number | null>(null);
  const pending = useRef<Entry[]>([]);
  const matches = useMemo(() => matcher(filters, currentBoot), [filters, currentBoot]);
  useEffect(() => {
    if (!running) return;
    let live = true;
    floor.current = null;
    pending.current = [];
    setEntries(null);
    setError(null);
    setOpen(null);

    const take = (batch: Entry[]) => {
      const fresh = batch.filter((e) => (num(e.__SEQNUM) ?? 0) > (floor.current ?? Infinity) && matches(e));
      if (fresh.length) setEntries((es) => [...fresh.reverse(), ...(es ?? [])].slice(0, KEEP));
    };
    const off = following
      ? device.listen("logs", "logs.follow", (p) => {
          const batch = (p as { entries?: Entry[] }).entries ?? [];
          if (floor.current === null) pending.current.push(...batch);
          else take(batch);
        })
      : () => {};

    device
      .query<Page>("logs", "logs.entries", { ...selection, limit: PAGE })
      .then((page) => {
        if (!live || !page) return;
        setEntries([...page.entries].reverse());
        setOlder({ cursor: page.first, more: page.more });
        floor.current = page.seqnum ?? Math.max(0, ...page.entries.map((e) => num(e.__SEQNUM) ?? 0));
        take(pending.current);
        pending.current = [];
      })
      .catch((e: Error) => live && setError(explain(e.message)));
    return () => {
      live = false;
      off();
    };
  }, [device, running, observed?.incarnation, selection, following, matches]);

  const loadOlder = async () => {
    if (!older.cursor) return;
    setLoadingOlder(true);
    try {
      const page = await device.query<Page>("logs", "logs.entries", { ...selection, limit: PAGE, before: older.cursor });
      if (page) {
        setEntries((es) => [...(es ?? []), ...[...page.entries].reverse()]);
        setOlder({ cursor: page.first, more: page.more });
      }
    } catch (e) {
      setError(explain((e as Error).message));
    } finally {
      setLoadingOlder(false);
    }
  };

  const set = (patch: Partial<Filters>) => setFilters((f) => ({ ...f, ...patch }));
  const counts = useMemo(() => {
    let errors = 0;
    let warnings = 0;
    for (const e of entries ?? []) {
      const p = num(e.PRIORITY) ?? 6;
      if (p <= 3) errors++;
      else if (p === 4) warnings++;
    }
    return { errors, warnings };
  }, [entries]);
  const unitOptions = useMemo(() => {
    const list = (unitList ?? []).filter((u) => !u.startsWith("systemd-coredump@") && !u.startsWith("session-"));
    if (filters.unit && !list.includes(filters.unit)) list.unshift(filters.unit);
    return list;
  }, [unitList, filters.unit]);

  return (
    <>
      <PageHeader
        title="Logs"
        subtitle="What this device has written, newest first."
        actions={
          <>
            {status?.source && <Chip>Source: {status.source === "journal" ? "journal" : "kernel and files"}</Chip>}
            {counts.errors > 0 && (
              <Chip tone="bad">
                <Dot tone="bad" />
                {counts.errors} error{counts.errors === 1 ? "" : "s"} shown
              </Chip>
            )}
            {counts.warnings > 0 && (
              <Chip tone="warn">
                {counts.warnings} warning{counts.warnings === 1 ? "" : "s"}
              </Chip>
            )}
          </>
        }
      />
      {status?.notes?.length ? (
        <p className="banner">
          <Dot tone="warn" /> {status.notes.join(" ")}
        </p>
      ) : null}

      <section className="g log-filters">
        <label className="field">
          <span>Unit</span>
          <select value={filters.unit} onChange={(e) => set({ unit: e.target.value })} disabled={!can(status, "unit")}>
            <option value="">All units</option>
            {unitOptions.map((u) => (
              <option key={u} value={u}>
                {u}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Priority, at least</span>
          <select value={filters.priority} onChange={(e) => set({ priority: e.target.value })} disabled={!can(status, "priority")}>
            <option value="">Any</option>
            {PRIORITIES.slice(0, 7).map((p) => (
              <option key={p} value={p}>
                {LABEL[p]}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Boot</span>
          <select value={filters.boot} onChange={(e) => set({ boot: e.target.value })} disabled={!can(status, "boot")}>
            <option value="current">Current{boots?.find((b) => b.index === 0) ? ` · ${day(boots.find((b) => b.index === 0)!.first_entry)}` : ""}</option>
            <option value="previous">Previous{boots?.find((b) => b.index === -1) ? ` · ${day(boots.find((b) => b.index === -1)!.first_entry)}` : ""}</option>
            <option value="all">All boots</option>
            {(boots ?? [])
              .filter((b) => b.index < -1)
              .reverse()
              .map((b) => (
                <option key={b.boot_id} value={b.boot_id}>
                  {day(b.first_entry)} → {day(b.last_entry)}
                </option>
              ))}
          </select>
        </label>
        <form
          className="field grow"
          onSubmit={(e) => {
            e.preventDefault();
            set({ grep: grepDraft.trim() });
          }}
        >
          <span>Search text</span>
          <input value={grepDraft} placeholder="e.g. timeout" onChange={(e) => setGrepDraft(e.target.value)} onBlur={() => grepDraft.trim() !== filters.grep && set({ grep: grepDraft.trim() })} spellCheck={false} />
        </form>
        <button type="button" className={`follow ${following ? "on" : ""}`} aria-pressed={following} onClick={() => setFollowing((f) => !f)}>
          <span className="follow-dot" aria-hidden="true" />
          {following ? "Following live" : "Follow live"}
        </button>
      </section>

      <section className={`log-list ${link !== "attached" ? "stale" : ""}`} aria-label="Entries" aria-live="off">
        {error && (
          <p className="outcome outcome-bad pad">
            <Dot tone="bad" /> {error}
          </p>
        )}
        {!entries && !error && <p className="muted pad">Reading the journal…</p>}
        {entries && entries.length === 0 && <p className="muted pad">No entry matches.</p>}
        {entries && entries.length > 0 && (
          <>
          <div className="log-head" aria-hidden="true">
            <span>Time</span>
            <span>Priority</span>
            <span>Source</span>
            <span>Message</span>
            <span />
          </div>
          <ul className="log-items">
            {entries.map((e) => {
              const key = String(e.__CURSOR ?? `${e.__REALTIME_TIMESTAMP}-${e.__SEQNUM}`);
              const p = num(e.PRIORITY);
              const tone = toneOf(p);
              const isOpen = open === key;
              const u = unitOf(e);
              return (
                <li key={key} className={`log-item tone-${tone} ${isOpen ? "open" : ""}`}>
                  <button type="button" className="log-row" aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : key)}>
                    <span className="log-time" title={full(num(e.__REALTIME_TIMESTAMP))}>
                      {time(num(e.__REALTIME_TIMESTAMP))}
                    </span>
                    <span className="log-prio">{p === null ? <span className="muted">—</span> : <PriorityTag p={p} />}</span>
                    <span className="log-who" title={u ?? undefined}>
                      {who(e)}
                    </span>
                    <span className="log-msg">{message(e.MESSAGE)}</span>
                    <span className="chev" aria-hidden="true">
                      <svg width="16" height="16" viewBox="0 0 24 24">
                        <path d="M6 9l6 6 6-6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                      </svg>
                    </span>
                  </button>
                  {isOpen && (
                    <div className="log-detail">
                      {u && (
                      <div className="g-actions">
                        {u !== filters.unit && (
                          <button type="button" className="btn btn-secondary" onClick={() => set({ unit: u })}>
                            Only {u}
                          </button>
                        )}
                        {u.endsWith(".service") && (
                          <a className="more" href={`/services/${encodeURIComponent(u)}`} onClick={followLink}>
                            {u} in Services ›
                          </a>
                        )}
                      </div>
                      )}
                      <dl className="log-fields">
                        {Object.keys(e)
                          .filter((k) => k !== "MESSAGE")
                          .sort()
                          .map((k) => (
                            <div key={k}>
                              <dt>{k}</dt>
                              <dd>{fieldText(e[k])}</dd>
                            </div>
                          ))}
                      </dl>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
          </>
        )}
        {entries && (
          <div className="log-foot">
            <span className="muted small">
              {entries.length} entr{entries.length === 1 ? "y" : "ies"} shown{following ? ", the newest as they are written" : ""}.
            </span>
            {older.more && (
              <button type="button" className="btn btn-secondary" disabled={loadingOlder} onClick={loadOlder}>
                {loadingOlder ? "Reading…" : "Load older"}
              </button>
            )}
          </div>
        )}
      </section>
    </>
  );
}

const LABEL: Record<string, string> = { emerg: "Emergency", alert: "Alert", crit: "Critical", err: "Error", warning: "Warning", notice: "Notice", info: "Info", debug: "Debug" };

function PriorityTag({ p }: { p: number }) {
  const name = PRIORITIES[p] ?? String(p);
  const tone = toneOf(p);
  return <span className={`prio prio-${tone}`}>{name === "err" ? "error" : name}</span>;
}

function toneOf(p: number | null): Tone | "note" {
  if (p === null) return "idle";
  if (p <= 3) return "bad";
  if (p === 4) return "warn";
  if (p === 5) return "note";
  return "idle";
}

/** Whether the source applies a filter; with no status yet, yes. */
function can(status: Status | null, filter: string): boolean {
  return !status?.filters || status.filters.includes(filter);
}

/** The page's filter, applied to what the stream brings: the stream carries every entry the account may read. */
function matcher(f: Filters, currentBoot?: string) {
  const prio = f.priority ? PRIORITIES.indexOf(f.priority) : null;
  const grep = f.grep.toLowerCase();
  return (e: Entry) => {
    if (f.unit && ![e._SYSTEMD_UNIT, e.UNIT, e._SYSTEMD_USER_UNIT, e.USER_UNIT, e.OBJECT_SYSTEMD_UNIT].includes(f.unit)) return false;
    if (prio !== null && (num(e.PRIORITY) ?? 7) > prio) return false;
    if (grep && !message(e.MESSAGE).toLowerCase().includes(grep)) return false;
    if (f.boot === "current" && currentBoot && e._BOOT_ID !== currentBoot) return false;
    if (f.boot !== "current" && f.boot !== "all") return false; // a past boot is written no more
    return true;
  };
}

function unitOf(e: Entry): string | null {
  for (const k of ["_SYSTEMD_UNIT", "_SYSTEMD_USER_UNIT", "UNIT", "USER_UNIT"]) if (typeof e[k] === "string" && e[k]) return e[k] as string;
  return null;
}

function who(e: Entry): string {
  if (e._TRANSPORT === "kernel") return "kernel";
  const id = e.SYSLOG_IDENTIFIER ?? e._COMM;
  if (typeof id === "string" && id) return id;
  return unitOf(e)?.replace(/\.service$/, "") ?? "—";
}

/** A field as the journal keeps it: a string, an array of bytes where it is not UTF-8, null above 4 KiB. */
function message(v: unknown): string {
  if (v === null) return "[too long to show: above 4 KiB]";
  if (Array.isArray(v)) return new TextDecoder().decode(Uint8Array.from(v as number[]));
  return v === undefined ? "" : String(v);
}

function fieldText(v: unknown): string {
  if (Array.isArray(v)) return message(v);
  return v === null ? "[above 4 KiB]" : String(v);
}

function num(v: unknown): number | null {
  if (typeof v === "number") return v;
  if (typeof v === "string" && v !== "" && !isNaN(+v)) return +v;
  return null;
}

function time(us: number | null): string {
  if (us === null) return "—";
  const d = new Date(us / 1000);
  const t = d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
  return d.toDateString() === new Date().toDateString() ? t : `${d.toLocaleDateString(undefined, { day: "numeric", month: "short" })} ${t}`;
}

function full(us: number | null): string {
  return us === null ? "" : new Date(us / 1000).toLocaleString(undefined, { dateStyle: "full", timeStyle: "medium" }) + `.${String(us % 1_000_000).padStart(6, "0")}`;
}

function day(us: number): string {
  return new Date(us / 1000).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

function explain(message: string): string {
  return /timeout/i.test(message) ? `${message}. A search for text through a long journal takes time: choose a boot, a unit or a priority to narrow it.` : message;
}
