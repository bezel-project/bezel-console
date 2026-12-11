import type { ReactNode } from "react";
import { bytes, dateTime, duration, percent } from "../format";
import { follow } from "../router";
import { Card, Chip, Dot, LINK_LABEL, LINK_TONE, type Tone } from "../ui/ui";
import { useAnswer, useDeviceState, useLive, useStream } from "../yoke/react";

// What the Plugins answer, as far as the overview reads it.
interface SystemInfo {
  hostname?: string;
  os_release?: { pretty_name?: string };
  kernel_version?: string;
  cpu_brand?: string;
  logical_cpus?: number;
  uptime_seconds?: number;
}
interface Cpu {
  sequence?: number;
  aggregate_usage_percent?: number;
  cores?: { core_index: number; usage_percent: number; frequency_mhz?: number }[];
}
interface Memory {
  sequence?: number;
  total_bytes?: number;
  used_bytes?: number;
  available_bytes?: number;
  usage_percent?: number;
  swap_total_bytes?: number;
  swap_used_bytes?: number;
}
interface Pressure {
  cpu?: { available?: boolean; some_avg10?: number };
  memory?: { available?: boolean; some_avg10?: number };
  load?: number[];
}
interface Filesystem {
  device: string;
  mountpoint: string;
  total: number;
  used: number;
  free: number;
  free_percent: number;
  read_only?: boolean;
}
interface Usage {
  sequence?: number;
  filesystems?: Filesystem[];
}
interface Sensor {
  id: string;
  kind: string;
  label?: string;
  device?: string;
  value: number | null;
  unit?: string;
  high?: number | null;
  critical?: number | null;
  level?: string | null;
}
interface Sensors {
  sequence?: number;
  sensors?: Sensor[];
}
interface Proc {
  pid: number;
  name: string;
  user?: string;
  state?: string;
  cpu_percent?: number;
  rss_bytes?: number;
}
interface Top {
  sequence?: number;
  by_cpu?: Proc[];
}

/** Where free space starts to want attention, and where it is short. */
const SPACE_LOW = 15;
const SPACE_SHORT = 5;

/**
 * The device at a glance, live: each figure as the Plugins send it. No chart of the past until the Plugins
 * hold the recent history; per-core load stands where the CPU's trend will go.
 */
export function Overview() {
  const { link, units } = useDeviceState();
  const info = useAnswer<SystemInfo>("system-info", "system.info").value;
  const uptime = useStream<{ uptime_seconds?: number }>("system-info", "system.uptime");
  const cpu = useStream<Cpu>("hw-monitor", "hw.cpu");
  const memory = useStream<Memory>("hw-monitor", "hw.memory");
  const pressure = useStream<Pressure>("hw-monitor", "hw.pressure");
  const usage = useLive<Usage>("storage", "storage.usage", "storage.usage");
  const sensors = useLive<Sensors>("sensors", "sensors.snapshot", "sensors.readings");
  const top = useLive<Top>("processes", "processes.top", "processes.top");
  const stale = link !== "attached";

  const filesystems = [...(usage?.filesystems ?? [])].filter((f) => f.total > 0).sort((a, b) => a.free_percent - b.free_percent);
  const fullest = filesystems[0];
  const temps = (sensors?.sensors ?? []).filter((s) => s.kind === "temperature" && s.value !== null);
  const hottest = [...temps].sort((a, b) => (b.value ?? 0) - (a.value ?? 0))[0];
  const upSeconds = uptime?.uptime_seconds ?? info?.uptime_seconds;

  // What wants attention: only what the device itself reports.
  const attention: { tone: Tone; title: ReactNode; line: string; href: string }[] = [];
  for (const u of Object.values(units)) {
    if (u.declared.kind === "plugin" && u.observed?.state !== "Running") {
      attention.push({ tone: "bad", title: <><span className="mono">{u.declared.identity}</span> is {u.observed?.state?.toLowerCase() ?? "absent"}</>, line: u.observed?.condition?.line ?? "The unit is not running.", href: "/" });
    }
  }
  for (const f of filesystems.filter((f) => f.free_percent < SPACE_LOW)) {
    attention.push({ tone: f.free_percent < SPACE_SHORT ? "bad" : "warn", title: <><span className="mono">{f.mountpoint}</span> is {percent(100 - f.free_percent)} full</>, line: `${bytes(f.free)} left on ${f.device}.`, href: "/storage" });
  }
  for (const s of (sensors?.sensors ?? []).filter((s) => s.level && s.level !== "normal")) {
    attention.push({ tone: s.level === "critical" ? "bad" : "warn", title: <>{sensorName(s)} is {s.level}</>, line: `${s.value} ${s.unit ?? ""}${s.critical ? `, critical at ${s.critical} ${s.unit ?? ""}` : ""}.`, href: "/" });
  }

  return (
    <>
      <header className="page-head">
        <div>
          <h1>
            <span className="mono">{info?.hostname ?? "This device"}</span> at a glance
          </h1>
          <p>Live state of this device{info?.os_release?.pretty_name ? `, ${info.os_release.pretty_name}` : ""}.</p>
        </div>
        <Chip tone={LINK_TONE[link]}>
          <Dot tone={LINK_TONE[link]} />
          {LINK_LABEL[link]}
        </Chip>
      </header>

      <div className={`stack ${stale ? "stale" : ""}`} aria-busy={stale}>
        <section className="tiles" aria-label="Health">
          <Tile title="CPU load" value={percent(cpu?.aggregate_usage_percent)} icon={CPU_ICON}>
            <span>{info?.logical_cpus ? `${info.logical_cpus} threads` : "—"}{pressure?.load ? ` · load ${pressure.load.map((l) => l.toFixed(2)).join(" ")}` : ""}</span>
            {pressureLine("CPU", pressure?.cpu)}
          </Tile>
          <Tile title="Memory in use" value={bytes(memory?.used_bytes)} badge={memory?.total_bytes ? `${percent(memory.usage_percent)} of ${bytes(memory.total_bytes)}` : undefined} icon={MEM_ICON}>
            <span>Available {bytes(memory?.available_bytes)} · {memory?.swap_total_bytes ? `swap ${bytes(memory.swap_used_bytes)} of ${bytes(memory.swap_total_bytes)}` : "no swap"}</span>
            {pressureLine("memory", pressure?.memory)}
          </Tile>
          <Tile
            title={fullest ? <>Space on <span className="mono">{fullest.mountpoint}</span></> : "Space"}
            value={fullest ? percent(100 - fullest.free_percent) : "—"}
            badge={fullest && fullest.free_percent < SPACE_LOW ? "Running low" : undefined}
            tone={fullest && fullest.free_percent < SPACE_LOW ? "warn" : undefined}
            icon={DISK_ICON}
          >
            <span>{fullest ? `${bytes(fullest.free)} free of ${bytes(fullest.total)}` : "No filesystem reported"}</span>
            <span>{fullest ? `The fullest of ${filesystems.length} filesystem${filesystems.length === 1 ? "" : "s"}` : ""}</span>
          </Tile>
          <Tile title="Uptime" value={duration(upSeconds)} icon={CLOCK_ICON}>
            <span>{upSeconds !== undefined ? `Booted ${dateTime(Date.now() - upSeconds * 1000)}` : "—"}</span>
            <span>
              Kernel <span className="mono">{info?.kernel_version ?? "—"}</span>
            </span>
          </Tile>
        </section>

        <div className="cols">
          <Card title="CPU, core by core" className="span-2">
            <p className="card-sub">Each core's load now{info?.cpu_brand ? `, ${info.cpu_brand}` : ""}.</p>
            <div className="cores" role="list">
              {(cpu?.cores ?? []).map((c) => (
                <div key={c.core_index} className="core" role="listitem" aria-label={`Core ${c.core_index}: ${percent(c.usage_percent)}`}>
                  <div className="core-bar">
                    <div className={`core-fill ${c.usage_percent >= 90 ? "hot" : ""}`} style={{ height: `${Math.max(2, Math.min(100, c.usage_percent))}%` }} />
                  </div>
                  <span className="core-label">{c.core_index}</span>
                </div>
              ))}
              {!cpu && <p className="muted">Waiting for the first reading…</p>}
            </div>
          </Card>

          <Card title="Temperature">
            {hottest ? (
              <div className="gauge-wrap">
                <Gauge value={hottest.value ?? 0} max={hottest.critical ?? Math.max(100, (hottest.value ?? 0) + 10)} unit={hottest.unit ?? "°C"} />
                <Chip tone={hottest.level === "critical" ? "bad" : hottest.level && hottest.level !== "normal" ? "warn" : "ok"}>
                  <Dot tone={hottest.level === "critical" ? "bad" : hottest.level && hottest.level !== "normal" ? "warn" : "ok"} />
                  {hottest.level && hottest.level !== "normal" ? hottest.level : "Within range"}
                </Chip>
                <span className="muted small center">
                  The hottest of {temps.length}: {sensorName(hottest)}
                  {hottest.critical ? ` · critical at ${hottest.critical} ${hottest.unit ?? ""}` : ""}
                </span>
              </div>
            ) : (
              <p className="muted">{sensors ? "No temperature sensor reported." : "Waiting for the sensors…"}</p>
            )}
          </Card>
        </div>

        <div className="cols">
          <Card
            title="Filesystems"
            actions={
              <a href="/storage" className="va" onClick={follow}>
                Storage ›
              </a>
            }
          >
            <div className="bars">
              {filesystems.map((f) => (
                <div key={f.device} className="bar-row">
                  <span className="mono">{f.mountpoint}</span>
                  <div className="bar">
                    <div className={`bar-fill ${f.free_percent < SPACE_LOW ? "warn" : ""}`} style={{ width: `${100 - f.free_percent}%` }} />
                  </div>
                  <span className={f.free_percent < SPACE_LOW ? "warn-text" : ""}>{percent(100 - f.free_percent)}</span>
                </div>
              ))}
              {usage && filesystems.length === 0 && <p className="muted">No filesystem reported.</p>}
            </div>
          </Card>

          <Card title="Busiest processes">
            <p className="card-sub">By CPU, right now.</p>
            <div className="procs">
              {(top?.by_cpu ?? []).slice(0, 5).map((p, i) => (
                <div key={p.pid} className="proc">
                  <span className={`proc-icon ${i === 0 ? "first" : ""}`} aria-hidden="true">
                    {p.name.slice(0, 2).toLowerCase()}
                  </span>
                  <span className="proc-name">
                    <span className="mono">{p.name}</span>
                    <span className="muted small">
                      PID {p.pid}
                      {p.user ? ` · ${p.user}` : ""} · {bytes(p.rss_bytes)}
                    </span>
                  </span>
                  <span className="proc-cpu">{percent(p.cpu_percent, 1)}</span>
                </div>
              ))}
            </div>
          </Card>

          <Card title="Needs attention" accent={attention.length > 0 ? "orange" : undefined}>
            <p className="card-sub">What the device reports now.</p>
            {attention.length === 0 ? (
              <p className="all-clear">
                <Dot tone="ok" /> Nothing needs attention.
              </p>
            ) : (
              attention.map((a, i) => (
                <a key={i} href={a.href} className="note" onClick={follow}>
                  <Chip tone={a.tone}>
                    <Dot tone={a.tone} />
                    {a.tone === "bad" ? "Problem" : "Warning"}
                  </Chip>
                  <span className="note-title">{a.title}</span>
                  <span className="muted small">{a.line}</span>
                </a>
              ))
            )}
          </Card>
        </div>
      </div>
    </>
  );
}

function sensorName(s: Sensor): string {
  return [s.device, s.label].filter(Boolean).join(" ") || s.id;
}

function pressureLine(what: string, p?: { available?: boolean; some_avg10?: number }): ReactNode {
  if (!p || !p.available) return <span>Pressure: not reported</span>;
  const v = p.some_avg10 ?? 0;
  return (
    <span>
      <span className="label">Pressure:</span> {v === 0 ? `${what} never stalled in the last 10 s` : `${what} stalled ${v.toFixed(1)}% of the last 10 s`}
    </span>
  );
}

function Tile({ title, value, badge, tone, icon, children }: { title: ReactNode; value: string; badge?: string; tone?: "warn"; icon: string; children: ReactNode }) {
  return (
    <div className={`g tile ${tone === "warn" ? "o" : ""}`}>
      <div className="tile-head">
        <span className="tile-title">{title}</span>
        <span className={`ic ${tone === "warn" ? "warn" : ""}`}>
          <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
            <path d={icon} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </span>
      </div>
      <div className="tile-value">
        <span className="big">{value}</span>
        {badge && <Chip tone={tone === "warn" ? "warn" : "idle"}>{badge}</Chip>}
      </div>
      <div className="tile-lines">{children}</div>
    </div>
  );
}

/** A half-ring from 0 to `max`, its fill the share of the value. */
function Gauge({ value, max, unit }: { value: number; max: number; unit: string }) {
  const share = Math.max(0, Math.min(1, value / max));
  const angle = Math.PI * (1 - share);
  const x = 110 + 80 * Math.cos(angle);
  const y = 110 - 80 * Math.sin(angle);
  return (
    <svg viewBox="0 0 220 128" className="gauge" role="img" aria-label={`${value} ${unit}, scale to ${max}`}>
      <defs>
        <linearGradient id="gg" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor="#4F8BFF" />
          <stop offset="0.6" stopColor="#8C6BFF" />
          <stop offset="1" stopColor="#FF8A3D" />
        </linearGradient>
      </defs>
      <path d="M30,110 A80,80 0 0 1 190,110" fill="none" stroke="rgba(255,255,255,0.08)" strokeWidth="16" strokeLinecap="round" />
      {share > 0 && <path d={`M30,110 A80,80 0 0 1 ${x.toFixed(1)},${y.toFixed(1)}`} fill="none" stroke="url(#gg)" strokeWidth="16" strokeLinecap="round" className="gauge-fill" />}
      <text x="110" y="100" textAnchor="middle" className="gauge-text">
        {value.toFixed(0)} {unit}
      </text>
    </svg>
  );
}

const CPU_ICON = "M6 6h12v12H6zM9 2v3M15 2v3M9 19v3M15 19v3M2 9h3M2 15h3M19 9h3M19 15h3";
const MEM_ICON = "M3 7h18v10H3zM7 17v3M11 17v3M15 17v3M7 10v4M11 10v4M15 10v4";
const DISK_ICON = "M5 6c0-1.7 3.1-3 7-3s7 1.3 7 3v12c0 1.7-3.1 3-7 3s-7-1.3-7-3zM5 6c0 1.7 3.1 3 7 3s7-1.3 7-3M5 12c0 1.7 3.1 3 7 3s7-1.3 7-3";
const CLOCK_ICON = "M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM12 7v5l3 2";
