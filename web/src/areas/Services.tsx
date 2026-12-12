import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { bytes, dateTime, duration } from "../format";
import { follow, navigate, usePath } from "../router";
import { Button, Chip, Confirm, Dot, PageHeader, type Tone } from "../ui/ui";
import { Refusal } from "../yoke/wire";
import { useDevice, useDeviceState } from "../yoke/react";

// What the services Plugin answers, as far as this page reads it.
type Scope = "system" | "user";
interface UnitRow {
  name: string;
  description: string;
  kind: string;
  load_state: string;
  active_state: string;
  sub_state: string;
  unit_file_state: string | null;
  job: string | null;
}
interface Page {
  total: number;
  next: number | null;
  units: UnitRow[];
}
interface Details extends Omit<UnitRow, "kind" | "job"> {
  fragment_path?: string | null;
  active_enter_usec?: number | null;
  state_change_usec?: number | null;
  requires?: string[];
  wants?: string[];
  wanted_by?: string[];
  main_pid?: number | null;
  exec_main_status?: number | null;
  result?: string | null;
  restart?: string | null;
  n_restarts?: number | null;
  memory_current?: number | null;
  cpu_usage_nsec?: number | null;
  tasks_current?: number | null;
  next_elapse_usec?: number | null;
  last_trigger_usec?: number | null;
  triggers?: string | null;
}
interface Change {
  scope: Scope;
  unit: string;
  active_state?: string | null;
  sub_state?: string | null;
}
interface Permissions {
  permissions?: { action: string; result: string }[];
  interactive?: boolean;
}

const KINDS: { id: string; label: string }[] = [
  { id: "service", label: "Services" },
  { id: "timer", label: "Timers" },
  { id: "socket", label: "Sockets" },
  { id: "target", label: "Targets" },
  { id: "", label: "All" },
];
type StateFilter = "all" | "active" | "failed" | "inactive";

/** What the Plugin always protects, whatever the application says: the Core and its guardian. */
const PROTECTED = /^yoke.*\.service$/;

/** The host's systemd units, live from the services Plugin; one selected in the path, `/services/<unit>`. */
export function Services() {
  const device = useDevice();
  const { link, units: yokeUnits } = useDeviceState();
  const path = usePath();
  const selected = path.startsWith("/services/") ? decodeURIComponent(path.slice("/services/".length)) : null;
  const [scope, setScope] = useState<Scope>(() => (new URLSearchParams(location.search).get("scope") === "user" ? "user" : "system"));
  const [kind, setKind] = useState("service");
  const [state, setState] = useState<StateFilter>("all");
  const [filter, setFilter] = useState("");
  const [rows, setRows] = useState<UnitRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reloads, setReloads] = useState(0);
  const relist = useCallback(() => setReloads((n) => n + 1), []);

  const observed = yokeUnits["services"]?.observed;
  const running = link === "attached" && observed?.state === "Running";

  // The list, every page of it: read when the unit runs, again when it starts anew, and when asked to.
  useEffect(() => {
    if (!running) return;
    let live = true;
    (async () => {
      const all: UnitRow[] = [];
      let offset: number | null = 0;
      while (offset !== null) {
        const page: Page | null = await device.query<Page>("services", "services.list", { scope, offset, limit: 500, ...(kind ? { kind } : {}) });
        if (!page) break;
        all.push(...page.units);
        offset = page.next;
      }
      // A template (`name@.service`) runs only as an instance of it: there is nothing to start by its own name.
      return all.filter((u) => !u.name.includes("@.")).sort((a, b) => Number(b.active_state === "failed") - Number(a.active_state === "failed") || a.name.localeCompare(b.name));
    })()
      .then((all) => live && (setRows(all), setError(null)))
      .catch((e: Error) => live && setError(e.message));
    return () => {
      live = false;
    };
  }, [device, running, observed?.incarnation, scope, kind, reloads]);

  // Each change of state, as the manager sends it: the row changes in place; a unit not listed yet has the list read again.
  const known = useRef<Set<string>>(new Set());
  known.current = new Set((rows ?? []).map((r) => r.name));
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = device.listen("services", "services.changes", (p) => {
      const c = p as Change;
      if (c.scope !== scope) return;
      if (kind && !c.unit.endsWith(`.${kind}`)) return;
      if (!known.current.has(c.unit)) {
        clearTimeout(timer);
        timer = setTimeout(relist, 1000);
        return;
      }
      setRows((rs) => rs?.map((r) => (r.name === c.unit ? { ...r, active_state: c.active_state ?? r.active_state, sub_state: c.sub_state ?? r.sub_state } : r)) ?? rs);
    });
    return () => {
      clearTimeout(timer);
      off();
    };
  }, [device, scope, kind, relist]);

  const counts = useMemo(() => {
    const c = { all: 0, active: 0, failed: 0, inactive: 0 };
    for (const r of rows ?? []) {
      c.all++;
      if (r.active_state === "active") c.active++;
      else if (r.active_state === "failed") c.failed++;
      else if (r.active_state === "inactive") c.inactive++;
    }
    return c;
  }, [rows]);

  const shown = useMemo(() => {
    const f = filter.trim().toLowerCase();
    return (rows ?? []).filter(
      (r) => (state === "all" || r.active_state === state) && (!f || r.name.toLowerCase().includes(f) || r.description.toLowerCase().includes(f)),
    );
  }, [rows, state, filter]);

  const select = (name: string | null) => navigate(name ? `/services/${encodeURIComponent(name)}${scope === "user" ? "?scope=user" : ""}` : "/services");
  const switchScope = (s: Scope) => {
    setScope(s);
    setRows(null);
    navigate(`/services${s === "user" ? "?scope=user" : ""}`);
  };

  const permissions = usePermissions(scope, running);
  const manage = permissions?.permissions?.find((p) => p.action === "manage-units")?.result;
  const daemon = useCommand();

  return (
    <>
      <PageHeader
        title="Services"
        subtitle={scope === "system" ? "The systemd units of this device." : "The units of the account Yoke runs as, on its own systemd manager."}
        actions={
          <Button disabled={!running || daemon.busy} onClick={() => daemon.run(scope, "reload-daemon", undefined, "Unit files reloaded.").then(relist)}>
            {daemon.busy ? "Reloading…" : "Reload unit files"}
          </Button>
        }
      />
      <Outcome result={daemon.result} />
      {scope === "system" && manage && manage !== "yes" && (
        <p className="banner">
          <Dot tone="warn" />
          <span>
            Reading is open, but polkit lets the console's account change system units only {manage === "auth" ? "after authenticating, which a Yoke unit cannot do" : "never"}: starting, stopping
            and the rest will be refused. A polkit rule for that account allows them.
          </span>
        </p>
      )}

      <div className="svc-filters">
        <div role="tablist" className="seg" aria-label="Manager">
          {(["system", "user"] as Scope[]).map((s) => (
            <button key={s} type="button" role="tab" aria-selected={scope === s} onClick={() => scope !== s && switchScope(s)}>
              {s === "system" ? "System" : "User"}
            </button>
          ))}
        </div>
        <div role="tablist" className="seg" aria-label="Kind of unit">
          {KINDS.map((k) => (
            <button key={k.id} type="button" role="tab" aria-selected={kind === k.id} onClick={() => kind !== k.id && (setKind(k.id), setRows(null))}>
              {k.label}
            </button>
          ))}
        </div>
        {(
          [
            ["all", "All", "idle"],
            ["active", "Active", "idle"],
            ["failed", "Failed", "bad"],
            ["inactive", "Inactive", "idle"],
          ] as [StateFilter, string, Tone][]
        ).map(([id, label, tone]) => (
          <button key={id} type="button" className={`chip chip-btn ${state === id ? "on" : ""} ${tone === "bad" && counts.failed > 0 ? "chip-bad" : ""}`} aria-pressed={state === id} onClick={() => setState(id)}>
            {tone === "bad" && counts.failed > 0 && <Dot tone="bad" />}
            {label} · {counts[id]}
          </button>
        ))}
        <input className="filter" aria-label="Filter units" placeholder="Filter units…" value={filter} onChange={(e) => setFilter(e.target.value)} spellCheck={false} />
      </div>

      <section className={`svc-list ${link !== "attached" ? "stale" : ""}`} aria-label="Units">
        {error && (
          <p className="outcome outcome-bad pad">
            <Dot tone="bad" /> {error}
          </p>
        )}
        {!rows && !error && <p className="muted pad">Reading the units…</p>}
        {rows && (
          <>
            <div className="svc-head" aria-hidden="true">
              <span>Unit</span>
              <span className="desc">Description</span>
              <span>State</span>
              <span>At boot</span>
              <span />
            </div>
            <ul className="svc-items">
              {shown.map((r) => {
                const open = r.name === selected;
                return (
                  <li key={r.name} className={`svc-item tone-${toneOf(r.active_state)} ${open ? "open" : ""}`}>
                    <a
                      className="svc-row"
                      href={`/services/${encodeURIComponent(r.name)}`}
                      aria-expanded={open}
                      onClick={(e) => (e.preventDefault(), select(open ? null : r.name))}
                    >
                      <span className="mono name" title={r.name}>
                        {r.name}
                      </span>
                      <span className="desc" title={r.description}>
                        {r.description || <span className="muted">—</span>}
                      </span>
                      <span>
                        <StateChip active={r.active_state} sub={r.sub_state} job={r.job} />
                      </span>
                      <span className="muted boot">{atBoot(r.unit_file_state)}</span>
                      <span className="chev" aria-hidden="true">
                        <svg width="16" height="16" viewBox="0 0 24 24">
                          <path d="M6 9l6 6 6-6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                        </svg>
                      </span>
                    </a>
                    {open && <UnitDetail key={`${scope}/${r.name}`} scope={scope} name={r.name} row={r} running={running} onChanged={relist} />}
                  </li>
                );
              })}
            </ul>
            {shown.length === 0 && <p className="muted pad">No unit matches.</p>}
          </>
        )}
        {rows && selected && !rows.some((r) => r.name === selected) && (
          <p className="muted pad">
            <span className="mono">{selected}</span> is not among the units listed here.
          </p>
        )}
      </section>
    </>
  );
}

function usePermissions(scope: Scope, running: boolean): Permissions | null {
  const device = useDevice();
  const [value, setValue] = useState<Permissions | null>(null);
  useEffect(() => {
    if (!running) return;
    let live = true;
    device
      .query<Permissions>("services", "services.permissions", { scope })
      .then((v) => live && setValue(v))
      .catch(() => live && setValue(null));
    return () => {
      live = false;
    };
  }, [device, scope, running]);
  return value;
}

/** A command to the services Plugin on one manager, and what came of it. */
function useCommand() {
  const device = useDevice();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ tone: Tone; text: string } | null>(null);
  const run = async (scope: Scope, verb: string, input: unknown, done?: string) => {
    setBusy(true);
    setResult(null);
    try {
      const r = await device.command("services", scope === "user" ? `services.user.${verb}` : `services.${verb}`, input);
      setResult(r.outcome === "failed" ? { tone: "bad", text: r.line || "Refused." } : { tone: r.outcome === "accepted" ? "warn" : "ok", text: done ?? r.line });
    } catch (e) {
      setResult({ tone: "bad", text: e instanceof Refusal ? `${e.message} (${e.code})` : String(e) });
    } finally {
      setBusy(false);
    }
  };
  return { busy, result, run };
}

function Outcome({ result }: { result: { tone: Tone; text: string } | null }) {
  if (!result) return null;
  return (
    <p className={`outcome outcome-${result.tone}`} role="status">
      <Dot tone={result.tone} /> {result.text}
    </p>
  );
}

function UnitDetail({ scope, name, row, running, onChanged }: { scope: Scope; name: string; row?: UnitRow; running: boolean; onChanged: () => void }) {
  const device = useDevice();
  const [details, setDetails] = useState<Details | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState<null | "stop" | "mask" | "disable">(null);
  const cmd = useCommand();
  const here = useRef<HTMLDivElement>(null);
  useEffect(() => {
    here.current?.parentElement?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, []);

  // Read again whenever the row's state moves, and after each command.
  const stamp = `${row?.active_state}/${row?.sub_state}/${row?.unit_file_state}/${cmd.result?.text ?? ""}`;
  useEffect(() => {
    if (!running) return;
    let live = true;
    device
      .query<Details>("services", "services.show", { unit: name, scope })
      .then((d) => live && (setDetails(d), setError(null)))
      .catch((e: Error) => live && setError(e.message));
    return () => {
      live = false;
    };
  }, [device, name, scope, running, stamp]);

  const d = details;
  const active = row?.active_state ?? d?.active_state;
  const fileState = row?.unit_file_state ?? d?.unit_file_state ?? null;
  const isProtected = PROTECTED.test(name);
  const can = !isProtected && !cmd.busy && running;
  const act = (verb: string, input: object = {}) => cmd.run(scope, verb, { unit: name, ...input }).then(onChanged);

  const facts: [string, ReactNode][] = [];
  if (d) {
    if (d.main_pid) facts.push(["Main PID", d.main_pid]);
    else if (d.exec_main_status !== null && d.exec_main_status !== undefined && active !== "active" && active !== "failed") facts.push(["Exit status", d.exec_main_status]);
    if (d.result && d.result !== "success" && active !== "failed") facts.push(["Result", d.result]);
    if (d.n_restarts) facts.push(["Restarts", `${d.n_restarts}${d.restart && d.restart !== "no" ? ` · policy ${d.restart}` : ""}`]);
    if (d.memory_current) facts.push(["Memory", bytes(d.memory_current)]);
    if (d.cpu_usage_nsec) facts.push(["CPU time", cpuTime(d.cpu_usage_nsec)]);
    if (d.tasks_current) facts.push(["Tasks", d.tasks_current]);
    if (d.state_change_usec) facts.push([active === "active" ? "Active since" : "Since", `${dateTime(d.state_change_usec / 1000)} · ${duration((Date.now() - d.state_change_usec / 1000) / 1000)} ago`]);
    if (d.next_elapse_usec) facts.push(["Next run", dateTime(d.next_elapse_usec / 1000)]);
    if (d.last_trigger_usec) facts.push(["Last run", dateTime(d.last_trigger_usec / 1000)]);
    if (d.triggers) facts.push(["Triggers", <span className="mono">{d.triggers}</span>]);
    if (d.fragment_path) facts.push(["File", <span className="mono small">{d.fragment_path}</span>]);
    if (d.wanted_by?.length) facts.push(["Wanted by", <span className="mono small">{d.wanted_by.join(", ")}</span>]);
  }

  const confirmText = {
    stop: { title: `Stop ${name}?`, body: "The unit stops now. It starts again at the next boot if it is enabled.", action: "Stop" },
    disable: { title: `Disable ${name}?`, body: "The unit no longer starts at boot. It keeps running until it is stopped.", action: "Disable" },
    mask: { title: `Mask ${name}?`, body: "Nothing can start the unit until it is unmasked: not a person, not another unit, not the boot.", action: "Mask" },
  };

  return (
    <div className="svc-expand" ref={here}>
      {active === "failed" && d?.exec_main_status ? (
        <p className="outcome outcome-bad">
          <Dot tone="bad" /> Failed{d.result && d.result !== "success" ? ` (${d.result})` : ""}, exit code {d.exec_main_status}.
        </p>
      ) : null}
      {error && (
        <p className="outcome outcome-bad">
          <Dot tone="bad" /> {error}
        </p>
      )}
      {facts.length > 0 && (
        <dl className="svc-facts">
          {facts.map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
      )}
      {isProtected ? (
        <p className="muted small">The Core runs as this unit: the console never stops or changes it.</p>
      ) : (
        <div className="g-actions">
          {active === "active" ? (
            <>
              <Button kind="primary" disabled={!can} onClick={() => act("restart")}>
                Restart
              </Button>
              {name.endsWith(".service") && (
                <Button disabled={!can} onClick={() => act("reload")}>
                  Reload
                </Button>
              )}
              <Button kind="danger" disabled={!can} onClick={() => setAsking("stop")}>
                Stop…
              </Button>
            </>
          ) : (
            <Button kind="primary" disabled={!can || fileState === "masked"} onClick={() => act("start")}>
              Start
            </Button>
          )}
          {active === "failed" && (
            <Button disabled={!can} onClick={() => act("reset-failed")}>
              Reset failed
            </Button>
          )}
          {fileState === "enabled" && (
            <Button disabled={!can} onClick={() => setAsking("disable")}>
              Disable…
            </Button>
          )}
          {fileState === "disabled" && (
            <Button disabled={!can} onClick={() => act("enable")}>
              Enable
            </Button>
          )}
          {fileState === "masked" ? (
            <Button disabled={!can} onClick={() => act("unmask")}>
              Unmask
            </Button>
          ) : (
            fileState !== null && (
              <Button kind="danger" disabled={!can} onClick={() => setAsking("mask")}>
                Mask…
              </Button>
            )
          )}
        </div>
      )}
      <Outcome result={cmd.result} />
      <a href={`/logs?unit=${encodeURIComponent(name)}`} className="more" onClick={follow}>
        Show this unit's logs ›
      </a>
      <Confirm
        open={asking !== null}
        title={asking ? confirmText[asking].title : ""}
        body={asking ? confirmText[asking].body : ""}
        expected={name}
        action={asking ? confirmText[asking].action : ""}
        onConfirm={async () => {
          if (asking) await act(asking);
        }}
        onClose={() => setAsking(null)}
      />
    </div>
  );
}

function toneOf(active: string): Tone {
  return active === "active" ? "ok" : active === "failed" ? "bad" : active === "inactive" ? "idle" : "warn";
}

function StateChip({ active, sub, job, detail }: { active: string; sub: string; job: string | null; detail?: string }) {
  const tone: Tone = active === "active" ? "ok" : active === "failed" ? "bad" : active === "inactive" ? "idle" : "warn";
  const label = job ? `${JOBS[job] ?? cap(job)}…` : active === "active" ? cap(sub || "active") : active === "inactive" ? "Inactive" : cap(active);
  return (
    <Chip tone={tone}>
      {tone !== "idle" && <Dot tone={tone} />}
      {label}
      {detail ? ` · ${detail}` : ""}
    </Chip>
  );
}

const JOBS: Record<string, string> = { start: "Starting", stop: "Stopping", restart: "Restarting", reload: "Reloading", "try-restart": "Restarting", "verify-active": "Checking" };

function atBoot(s: string | null): string {
  if (!s) return "—";
  return { enabled: "Enabled", disabled: "Disabled", static: "Static", masked: "Masked", indirect: "Indirect", generated: "Generated", alias: "Alias", "enabled-runtime": "Enabled for now" }[s] ?? cap(s);
}

function cap(s: string): string {
  return s ? s[0].toUpperCase() + s.slice(1) : s;
}

function cpuTime(ns: number): string {
  const s = ns / 1e9;
  return s < 60 ? `${s.toFixed(1)} s` : duration(s);
}
