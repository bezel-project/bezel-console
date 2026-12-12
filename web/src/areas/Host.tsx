import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { Button, Card, Chip, Confirm, Dot, PageHeader, type Tone } from "../ui/ui";
import { Refusal } from "../yoke/wire";
import { useAnswer, useDevice, useDeviceState, useLive } from "../yoke/react";

// What the host Plugin answers, as far as this page reads it.
type Can = "yes" | "challenge" | "no" | "na";
interface Status {
  sequence?: number;
  backend?: "systemd" | "kernel";
  hostname?: { static?: string; pretty?: string; transient?: string };
  timezone?: string;
  ntp?: boolean | null;
  ntp_available?: boolean | null;
  synchronized?: boolean | null;
  local_rtc?: boolean | null;
  can?: { reboot?: Can; poweroff?: Can };
  inhibitors?: { who: string; why: string; what: string; mode: string }[];
  preparing?: boolean | null;
  time_us?: number;
}
interface Permissions {
  permissions?: { action: string; result: "yes" | "auth" | "no" | "na" }[];
}

/** A static hostname as the Plugin takes it: 1 to 64 letters, digits, hyphens and dots, no label starting or ending with a hyphen. */
const STATIC_NAME = /^(?=.{1,64}$)[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)*$/;

/** The host's identity, clock and power, from the host Plugin. */
export function Host() {
  const { link } = useDeviceState();
  const status = useLive<Status>("host", "host.status", "host.status");
  const permissions = useAnswer<Permissions>("host", "host.permissions").value;
  const stale = link !== "attached";
  const name = status?.hostname?.static || status?.hostname?.transient || "";
  const readOnly = status?.backend === "kernel";

  // What polkit lets the unit's account do, by action. `auth` is a refusal for a unit: it has nobody to authenticate.
  const allowed = (prefix: string) => {
    const found = (permissions?.permissions ?? []).filter((p) => p.action.startsWith(prefix));
    return found.length === 0 ? null : found.some((p) => p.result === "yes");
  };

  return (
    <>
      <PageHeader title="Host" subtitle={<>Identity, clock and power of <span className="mono">{name || "this device"}</span>.</>} />
      {readOnly && (
        <p className="banner">
          <Dot tone="warn" /> This host runs no systemd: its names and clock are shown as the kernel and <span className="mono">/etc</span> say, and cannot be changed from here.
        </p>
      )}
      <div className={`host-grid ${stale ? "stale" : ""}`} aria-busy={stale}>
        <Identity status={status} disabled={readOnly || !status} denied={allowed("org.freedesktop.hostname1.") === false} />
        <Clock status={status} disabled={readOnly || !status} denied={allowed("org.freedesktop.timedate1.") === false} />
        <Power status={status} name={name} />
      </div>
    </>
  );
}

/** A command to the host Plugin, and what came of it, in words. */
function useHostCommand() {
  const device = useDevice();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ tone: Tone; text: string } | null>(null);
  const run = async (type: string, input: unknown, done: string): Promise<boolean> => {
    setBusy(true);
    setResult(null);
    try {
      const r = await device.command("host", type, input);
      const ok = r.outcome !== "failed";
      setResult(ok ? { tone: "ok", text: done } : { tone: "bad", text: r.line || "The host refused it." });
      return ok;
    } catch (e) {
      setResult({ tone: "bad", text: e instanceof Refusal ? `${e.message} (${e.code})` : String(e) });
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { busy, result, run, clear: () => setResult(null) };
}

function Outcome({ result }: { result: { tone: Tone; text: string } | null }) {
  if (!result) return null;
  return (
    <p className={`outcome outcome-${result.tone}`} role="status">
      <Dot tone={result.tone} /> {result.text}
    </p>
  );
}

function Denied({ children }: { children: ReactNode }) {
  return <p className="muted small">{children}</p>;
}

const POLKIT_NOTE = "polkit does not let the console's account change this without authenticating, and a Yoke unit has nobody to authenticate: the host will refuse it. A polkit rule for that account allows it.";

function Identity({ status, disabled, denied }: { status: Status | null; disabled: boolean; denied: boolean }) {
  const current = status?.hostname;
  const [staticName, setStatic] = useState("");
  const [pretty, setPretty] = useState("");
  const [touched, setTouched] = useState(false);
  const cmd = useHostCommand();

  // The fields follow the host until the person types in them.
  useEffect(() => {
    if (!touched) {
      setStatic(current?.static ?? "");
      setPretty(current?.pretty ?? "");
    }
  }, [current?.static, current?.pretty, touched]);

  const changes: { static?: string; pretty?: string } = {};
  if (staticName !== (current?.static ?? "")) changes.static = staticName;
  if (pretty !== (current?.pretty ?? "")) changes.pretty = pretty;
  const invalid = changes.static !== undefined && !STATIC_NAME.test(staticName);
  const dirty = Object.keys(changes).length > 0;

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!dirty || invalid) return;
    if (await cmd.run("host.hostname.set", changes, "Saved.")) setTouched(false);
  };

  return (
    <Card title="Identity" className="host-card">
      <form className="form" onSubmit={save}>
        <label className="field">
          <span>Static hostname</span>
          <input
            className="mono"
            value={staticName}
            disabled={disabled}
            spellCheck={false}
            autoComplete="off"
            aria-invalid={invalid}
            onChange={(e) => (setTouched(true), cmd.clear(), setStatic(e.target.value))}
          />
        </label>
        {invalid && <p className="field-error">1 to 64 letters, digits, hyphens and dots; no part may begin or end with a hyphen.</p>}
        <label className="field">
          <span>Pretty name</span>
          <input value={pretty} disabled={disabled} placeholder="None" autoComplete="off" onChange={(e) => (setTouched(true), cmd.clear(), setPretty(e.target.value))} />
        </label>
        <p className="muted small">
          Transient hostname <span className="mono">{current?.transient || "—"}</span>
          {current?.transient && current.transient === current.static ? ", the same as the static one." : "."}
        </p>
        {denied && <Denied>{POLKIT_NOTE}</Denied>}
        <div className="g-actions">
          <button type="submit" className="btn btn-primary" disabled={disabled || !dirty || invalid || cmd.busy}>
            {cmd.busy ? "Saving…" : "Save identity"}
          </button>
          {dirty && (
            <Button onClick={() => (setTouched(false), cmd.clear())} disabled={cmd.busy}>
              Undo
            </Button>
          )}
        </div>
        <Outcome result={cmd.result} />
      </form>
    </Card>
  );
}

function Clock({ status, disabled, denied }: { status: Status | null; disabled: boolean; denied: boolean }) {
  const zones = useAnswer<{ timezones?: string[] }>("host", "host.timezones").value?.timezones;
  const zone = status?.timezone;
  const now = useHostNow(status?.time_us);
  const cmd = useHostCommand();
  const [manual, setManual] = useState("");

  const sync: { tone: Tone; label: string } =
    status?.synchronized === true ? { tone: "ok", label: "Synchronised" } : status?.synchronized === false ? { tone: "warn", label: "Not synchronised" } : { tone: "idle", label: "Unknown" };
  const ntpOn = status?.ntp === true;

  return (
    <Card title="Clock" className="host-card" actions={<Chip tone={sync.tone}><Dot tone={sync.tone} />{sync.label}</Chip>}>
      <div className="form">
        <div className="clock">
          <span className="clock-time">{now !== null ? fmt(now, zone, { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false }) : "—"}</span>
          <span className="muted small">
            {now !== null ? fmt(now, zone, { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZoneName: "longOffset" }) : ""}
          </span>
        </div>

        <label className="field">
          <span>Time zone</span>
          <select
            value={zone ?? ""}
            disabled={disabled || cmd.busy || !zones}
            onChange={(e) => cmd.run("host.timezone.set", { timezone: e.target.value }, `Time zone set to ${e.target.value}.`)}
          >
            {zone && !zones?.includes(zone) && <option value={zone}>{zone}</option>}
            {(zones ?? []).map((z) => (
              <option key={z} value={z}>
                {z}
              </option>
            ))}
          </select>
        </label>

        <label className="switch-row">
          <span>
            Synchronise with NTP
            {status?.ntp_available === false && <span className="muted small"> · no NTP service on this host</span>}
          </span>
          <input
            type="checkbox"
            role="switch"
            checked={ntpOn}
            disabled={disabled || cmd.busy || status?.ntp_available === false || status?.ntp === null}
            onChange={(e) => cmd.run("host.ntp.set", { on: e.target.checked }, e.target.checked ? "NTP is on." : "NTP is off.")}
          />
        </label>

        <form
          className="manual"
          onSubmit={(e) => {
            e.preventDefault();
            const ms = zonedToEpoch(manual, zone);
            if (ms !== null) cmd.run("host.time.set", { time_us: ms * 1000 }, "The time is set.");
          }}
        >
          <label className="field">
            <span>Set the time by hand{zone ? `, in ${zone}` : ""}</span>
            <input type="datetime-local" step={1} value={manual} disabled={disabled || ntpOn || cmd.busy} onChange={(e) => setManual(e.target.value)} />
          </label>
          <div className="g-actions">
            <button type="submit" className="btn btn-secondary" disabled={disabled || ntpOn || cmd.busy || !manual}>
              Set time
            </button>
            <Button disabled={disabled || ntpOn || cmd.busy} onClick={() => cmd.run("host.time.set", { time_us: Date.now() * 1000 }, "The time is set to this browser's.")}>
              Use this browser's time
            </Button>
          </div>
          {ntpOn && <p className="muted small">Setting the time by hand needs NTP off.</p>}
        </form>

        <p className="muted small">
          {status?.local_rtc === true ? "The hardware clock keeps local time." : status?.local_rtc === false ? "The hardware clock keeps UTC." : ""}
        </p>
        {denied && <Denied>{POLKIT_NOTE}</Denied>}
        <Outcome result={cmd.result} />
      </div>
    </Card>
  );
}

function Power({ status, name }: { status: Status | null; name: string }) {
  const cmd = useHostCommand();
  const [asking, setAsking] = useState<null | "reboot" | "poweroff">(null);
  const inhibitors = status?.inhibitors ?? [];
  const verb = asking === "poweroff" ? "Power off" : "Restart";

  const why = (can?: Can) =>
    can === "no" ? "logind does not let the console's account do this." : can === "challenge" ? "logind asks for authentication, which a Yoke unit cannot give." : can === "na" ? "This host cannot do this." : null;
  const reboot = why(status?.can?.reboot);
  const poweroff = why(status?.can?.poweroff);

  return (
    <Card title="Power" accent="orange" className="host-card">
      <div className="form">
        <p className="lead">Restarting or powering off drops every connection to this device, this console included. After powering off, someone on site has to turn it back on.</p>
        {status?.preparing && (
          <p className="outcome outcome-warn">
            <Dot tone="warn" /> The host is shutting down.
          </p>
        )}
        {inhibitors.length > 0 && (
          <div>
            <p className="muted small">Holding a shutdown back:</p>
            <ul className="inhibitors">
              {inhibitors.map((i, n) => (
                <li key={n}>
                  <span className="mono">{i.who}</span> <span className="muted">— {i.why}</span>
                  {i.mode === "block" && <Chip tone="warn">blocks</Chip>}
                </li>
              ))}
            </ul>
          </div>
        )}
        <div className="g-actions">
          <Button kind="danger" disabled={!status || !name || reboot !== null || cmd.busy} onClick={() => (cmd.clear(), setAsking("reboot"))}>
            Restart…
          </Button>
          <Button kind="danger" disabled={!status || !name || poweroff !== null || cmd.busy} onClick={() => (cmd.clear(), setAsking("poweroff"))}>
            Power off…
          </Button>
        </div>
        {reboot && <p className="muted small">Restart: {reboot}</p>}
        {poweroff && poweroff !== reboot && <p className="muted small">Power off: {poweroff}</p>}
        <Outcome result={cmd.result} />
      </div>
      <Confirm
        open={asking !== null}
        title={`${verb} ${name}?`}
        body={asking === "poweroff" ? "The device turns off and stays off until someone on site turns it on." : "The device restarts. This console reconnects once it is back."}
        expected={name}
        action={verb}
        onConfirm={async () => {
          const type = asking === "poweroff" ? "host.poweroff" : "host.reboot";
          await cmd.run(type, { confirm: name }, asking === "poweroff" ? "Powering off." : "Restarting.");
        }}
        onClose={() => setAsking(null)}
      />
    </Card>
  );
}

/** The host's time now, in ms since the epoch: its last reading, carried forward on this browser's clock. */
function useHostNow(timeUs?: number): number | null {
  const offset = useMemo(() => (timeUs === undefined ? null : timeUs / 1000 - Date.now()), [timeUs]);
  const [tick, setTick] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setTick(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  return offset === null ? null : tick + offset;
}

function fmt(ms: number, zone: string | undefined, opts: Intl.DateTimeFormatOptions): string {
  try {
    return new Intl.DateTimeFormat(undefined, { ...opts, timeZone: zone }).format(ms);
  } catch {
    return new Intl.DateTimeFormat(undefined, opts).format(ms);
  }
}

/** A wall time (`YYYY-MM-DDTHH:MM[:SS]`) in `zone`, as ms since the epoch. */
function zonedToEpoch(wall: string, zone?: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(wall);
  if (!m) return null;
  const asUtc = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] ?? 0));
  if (!zone) return new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] ?? 0)).getTime();
  const offsetAt = (t: number) => {
    const p = Object.fromEntries(
      new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })
        .formatToParts(t)
        .map((x) => [x.type, x.value]),
    );
    return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - t;
  };
  const first = asUtc - offsetAt(asUtc);
  return asUtc - offsetAt(first);
}
