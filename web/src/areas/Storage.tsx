import { useMemo, useState, type FormEvent, type ReactNode } from "react";
import { bytes, duration, percent } from "../format";
import { Button, Chip, Confirm, Dot, PageHeader, type Tone } from "../ui/ui";
import { Refusal } from "../yoke/wire";
import { useAnswer, useDevice, useDeviceState, useLive, useStream } from "../yoke/react";

// What the storage Plugin answers, as far as this page reads it.
interface Drive {
  id: string;
  device: string | null;
  model?: string;
  vendor?: string;
  serial?: string;
  bus?: string;
  size: number;
  removable: boolean;
  ejectable: boolean;
  can_power_off: boolean;
  rotational?: boolean;
  media_available?: boolean;
  failing?: boolean;
}
interface BlockDevice {
  name: string;
  path: string;
  kind: string;
  drive: string | null;
  parent: string | null;
  size: number;
  fstype: string | null;
  label: string | null;
  uuid: string | null;
  usage: string | null;
  mountpoints: string[];
  read_only: boolean;
  removable: boolean;
  partition_type: string | null;
  partition_table: string | null;
  cleartext: string | null;
  backing_file: string | null;
}
interface Devices {
  sequence?: number;
  backend?: "udisks2" | "kernel";
  drives?: Drive[];
  devices?: BlockDevice[];
}
interface Filesystem {
  device: string;
  mountpoint: string;
  total: number;
  free: number;
  free_percent: number;
}
interface Usage {
  sequence?: number;
  filesystems?: Filesystem[];
}
interface Io {
  devices?: { device: string; read_bps: number; write_bps: number; busy_percent: number }[];
}
interface Health {
  health?: {
    drive: string;
    available?: boolean;
    passed?: boolean | null;
    reason?: string;
    temperature_c?: number | null;
    power_on_hours?: number | null;
    bad_sectors?: number | null;
    life_time?: number[] | null;
    pre_eol?: string | null;
    state?: string | null;
  }[];
}

/** What the Plugin keeps from any change: whatever holds these, the EFI system partition, a swap, and what sits on them. */
const SYSTEM_MOUNTS = ["/", "/boot", "/boot/efi", "/efi", "/usr", "/var", "/etc", "/home", "/root", "/opt", "/srv", "/nix", "/sysroot"];
const ESP = "c12a7328-f81f-11d2-ba4b-00a0c93ec93b";
/** Where free space starts to want attention. */
const SPACE_LOW = 15;

/** The host's drives, what is on them, how full and how busy they are, and what may be done with them. */
export function Storage() {
  const { link } = useDeviceState();
  const devices = useLive<Devices>("storage", "storage.devices", "storage.devices");
  const usage = useLive<Usage>("storage", "storage.usage", "storage.usage");
  const io = useStream<Io>("storage", "storage.io");
  const health = useAnswer<Health>("storage", "storage.health").value;
  const permissions = useAnswer<{ permissions?: { action: string; result: string }[] }>("storage", "storage.permissions").value;
  const readOnly = devices?.backend === "kernel";

  const all = devices?.devices ?? [];
  const byPath = useMemo(() => new Map(all.map((d) => [d.path, d])), [all]);
  const space = useMemo(() => new Map((usage?.filesystems ?? []).map((f) => [f.device, f])), [usage]);
  const rates = useMemo(() => new Map((io?.devices ?? []).map((r) => [r.device, r])), [io]);

  // A device holds the system where it, or anything on it, does.
  const children = (path: string) => all.filter((d) => d.parent === path || (byPath.get(path)?.cleartext === d.path));
  const holdsSystem = (d: BlockDevice): string | null => {
    const stack = [d];
    while (stack.length) {
      const x = stack.pop()!;
      const m = x.mountpoints.find((mp) => SYSTEM_MOUNTS.includes(mp));
      if (m) return `holds the system's ${m}`;
      if (x.partition_type?.toLowerCase() === ESP) return "is the EFI system partition";
      if (x.fstype === "swap") return "is a swap";
      stack.push(...children(x.path));
    }
    return null;
  };

  const drives = devices?.drives ?? [];
  const onDrive = (id: string) => all.filter((d) => d.drive === id);
  const loose = all.filter((d) => !d.drive && d.kind !== "loop" && !d.backing_file && !all.some((o) => o.cleartext === d.path));
  // polkit's `-system` actions are UDisks2's for fixed drives; the others, for removable ones.
  const perms = (permissions?.permissions ?? []).filter((p) => !p.action.includes("smart") && !p.action.endsWith("-others"));
  const fixedDenied = perms.some((p) => p.action.endsWith("-system") && p.result !== "yes");
  const removableDenied = perms.some((p) => !p.action.endsWith("-system") && p.result !== "yes");

  return (
    <>
      <PageHeader
        title="Storage"
        subtitle={`The drives of this device, what is on them, and how full and busy they are${devices?.backend ? `, read through ${devices.backend === "udisks2" ? "UDisks2" : "the kernel"}` : ""}.`}
      />
      {readOnly && (
        <p className="banner">
          <Dot tone="warn" /> This host runs no UDisks2: its storage is shown as the kernel tells it, and nothing can be mounted or changed from here.
        </p>
      )}
      {!readOnly && (fixedDenied || removableDenied) && (
        <p className="banner">
          <Dot tone="warn" />
          <span>
            {removableDenied
              ? "polkit lets the console's account change neither fixed nor removable devices without authenticating, which a Yoke unit cannot do: mounting and the rest will be refused."
              : "polkit lets the console's account change removable devices, but a fixed drive's only after authenticating, which a Yoke unit cannot do: mounting a fixed drive's partitions will be refused."}{" "}
            A polkit rule for that account allows them.
          </span>
        </p>
      )}

      <div className={`stack ${link !== "attached" ? "stale" : ""}`}>
        {!devices && <p className="muted">Reading the drives…</p>}
        {drives.map((drive) => {
          const disk = all.find((d) => d.drive === drive.id && d.kind === "disk") ?? all.find((d) => d.path === drive.device);
          const h = health?.health?.find((x) => x.drive === drive.id);
          const r = disk ? rates.get(disk.path) : undefined;
          return (
            <DriveCard key={drive.id} drive={drive} health={h} rate={r} readOnly={readOnly} system={disk ? holdsSystem(disk) : null}>
              {onDrive(drive.id)
                .filter((d) => d.kind !== "disk" || onDrive(drive.id).length === 1)
                .map((d) => (
                  <DeviceRow key={d.path} d={d} fs={space.get(d.path) ?? (d.cleartext ? space.get(d.cleartext) : undefined)} cleartext={d.cleartext ? byPath.get(d.cleartext) : undefined} system={holdsSystem(d)} readOnly={readOnly} />
                ))}
            </DriveCard>
          );
        })}
        {loose.length > 0 && (
          <section className="g drive">
            <header className="drive-head">
              <div>
                <h2>Other devices</h2>
                <p className="muted small">Volumes on no drive of their own: unlocked, logical or in an array.</p>
              </div>
            </header>
            <ul className="dev-list">
              {loose.map((d) => (
                <DeviceRow key={d.path} d={d} fs={space.get(d.path)} system={holdsSystem(d)} readOnly={readOnly} />
              ))}
            </ul>
          </section>
        )}
      </div>
    </>
  );
}

/** A command to the storage Plugin, and what came of it, in words. */
function useCommand() {
  const device = useDevice();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ tone: Tone; text: string } | null>(null);
  const run = async (type: string, input: object, done: string) => {
    setBusy(true);
    setResult(null);
    try {
      const r = await device.command("storage", type, input);
      setResult(r.outcome === "failed" ? { tone: "bad", text: r.line || "Refused." } : r.outcome === "accepted" ? { tone: "warn", text: r.line } : { tone: "ok", text: done });
      return r.outcome !== "failed";
    } catch (e) {
      setResult({ tone: "bad", text: e instanceof Refusal ? `${e.message} (${e.code})` : String(e) });
      return false;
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

function DriveCard({ drive, health, rate, system, readOnly, children }: { drive: Drive; health?: NonNullable<Health["health"]>[number]; rate?: NonNullable<Io["devices"]>[number]; system: string | null; readOnly: boolean; children: ReactNode }) {
  const cmd = useCommand();
  const [asking, setAsking] = useState(false);
  const failing = drive.failing || health?.passed === false || health?.pre_eol === "urgent";
  const name = [drive.vendor, drive.model].filter(Boolean).join(" ") || drive.id;
  const life = health?.life_time?.length ? Math.max(...health.life_time) : null;

  return (
    <section className={`g drive ${failing ? "o" : ""}`}>
      <header className="drive-head">
        <span className="ic">
          <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
            <path d={drive.removable ? "M8 3h8v6H8zM6 9h12v12H6zM10 5v2M14 5v2" : "M3 6h18v12H3zM7 14h.01M11 14h6"} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </span>
        <div className="drive-title">
          <h2>{name}</h2>
          <p className="muted small">
            {bytes(drive.size)}
            {drive.bus ? ` · ${drive.bus.toUpperCase()}` : ""}
            {drive.rotational === false ? " · solid state" : drive.rotational ? " · spinning" : ""}
            {drive.serial ? ` · ${drive.serial}` : ""}
            {drive.device ? (
              <>
                {" · "}
                <span className="mono">{drive.device}</span>
              </>
            ) : null}
          </p>
        </div>
        <div className="drive-chips">
          {drive.removable && <Chip>Removable</Chip>}
          {system && <Chip>System</Chip>}
          {failing ? (
            <Chip tone="bad">
              <Dot tone="bad" />
              {health?.reason || (health?.pre_eol === "urgent" ? "End of life" : "Failing")}
            </Chip>
          ) : health?.passed ? (
            <Chip tone="ok">
              <Dot tone="ok" />
              Healthy
            </Chip>
          ) : null}
        </div>
      </header>

      <dl className="drive-facts">
        <div>
          <dt>Reading</dt>
          <dd>{rate ? `${bytes(rate.read_bps)}/s` : "—"}</dd>
        </div>
        <div>
          <dt>Writing</dt>
          <dd>{rate ? `${bytes(rate.write_bps)}/s` : "—"}</dd>
        </div>
        <div>
          <dt>Busy</dt>
          <dd>{rate ? percent(rate.busy_percent) : "—"}</dd>
        </div>
        {health?.temperature_c != null && (
          <div>
            <dt>Temperature</dt>
            <dd>{health.temperature_c.toFixed(0)} °C</dd>
          </div>
        )}
        {health?.power_on_hours != null && (
          <div>
            <dt>Powered on</dt>
            <dd>{duration(health.power_on_hours * 3600)}</dd>
          </div>
        )}
        {health?.bad_sectors ? (
          <div>
            <dt>Bad sectors</dt>
            <dd>{health.bad_sectors}</dd>
          </div>
        ) : null}
        {life !== null && (
          <div>
            <dt>Life used</dt>
            <dd>{life >= 11 ? "past its rated life" : `${(life - 1) * 10}–${life * 10}%`}</dd>
          </div>
        )}
      </dl>

      <ul className="dev-list">{children}</ul>

      {!readOnly && !system && (drive.ejectable || drive.can_power_off) && drive.device && (
        <div className="g-actions">
          {drive.ejectable && (
            <Button disabled={cmd.busy} onClick={() => cmd.run("storage.eject", { device: drive.device! }, "Ejected.")}>
              Eject
            </Button>
          )}
          {drive.can_power_off && (
            <Button kind="danger" disabled={cmd.busy} onClick={() => setAsking(true)}>
              Power off…
            </Button>
          )}
        </div>
      )}
      <Outcome result={cmd.result} />
      {drive.device && (
        <Confirm
          open={asking}
          title={`Power off ${name}?`}
          body="Whatever is mounted from it is unmounted first. The drive stays off until it is plugged in again."
          expected={drive.device}
          action="Power off"
          onConfirm={async () => {
            await cmd.run("storage.power-off", { device: drive.device! }, "Powered off: it can be removed.");
          }}
          onClose={() => setAsking(false)}
        />
      )}
    </section>
  );
}

function DeviceRow({ d, fs, cleartext, system, readOnly }: { d: BlockDevice; fs?: Filesystem; cleartext?: BlockDevice; system: string | null; readOnly: boolean }) {
  const cmd = useCommand();
  const [unlocking, setUnlocking] = useState(false);
  const used = fs ? 100 - fs.free_percent : null;
  const low = fs ? fs.free_percent < SPACE_LOW : false;
  const encrypted = d.usage === "crypto" || d.fstype === "crypto_LUKS";
  const mounted = d.mountpoints.length > 0;
  const mountable = d.usage === "filesystem" && !encrypted;
  const shownMounts = mounted ? d.mountpoints : cleartext?.mountpoints ?? [];

  return (
    <li className={`dev ${low ? "tone-warn" : ""}`}>
      <div className="dev-main">
        <div className="dev-name">
          <span className="mono">{d.name}</span>
          <span className="muted small">
            {[d.label && `"${d.label}"`, d.fstype ?? (d.kind === "disk" ? d.partition_table?.toUpperCase() : null), bytes(d.size)].filter(Boolean).join(" · ")}
          </span>
        </div>
        <div className="dev-mounts">
          {shownMounts.length > 0 ? (
            shownMounts.map((m) => (
              <span key={m} className="mono small">
                {m}
              </span>
            ))
          ) : (
            <span className="muted small">{encrypted ? (d.cleartext ? "Unlocked" : "Locked") : mountable ? "Not mounted" : d.fstype === "swap" ? "Swap" : "—"}</span>
          )}
        </div>
        <div className="dev-space">
          {fs ? (
            <>
              <div className="bar" title={`${bytes(fs.free)} free of ${bytes(fs.total)}`}>
                <div className={`bar-fill ${low ? "warn" : ""}`} style={{ width: `${used}%` }} />
              </div>
              <span className={`small ${low ? "warn-text" : "muted"}`}>
                {percent(used)} · {bytes(fs.free)} free
              </span>
            </>
          ) : null}
        </div>
        <div className="dev-actions">
          {system ? (
            <span className="muted small" title={`${d.path} ${system}: never changed here`}>
              System
            </span>
          ) : readOnly ? null : (
            <>
              {mountable && !mounted && (
                <Button disabled={cmd.busy} onClick={() => cmd.run("storage.mount", { device: d.path }, "Mounted.")}>
                  Mount
                </Button>
              )}
              {mountable && mounted && (
                <Button disabled={cmd.busy} onClick={() => cmd.run("storage.unmount", { device: d.path }, "Unmounted.")}>
                  Unmount
                </Button>
              )}
              {encrypted && !d.cleartext && (
                <Button disabled={cmd.busy} onClick={() => setUnlocking((u) => !u)}>
                  Unlock…
                </Button>
              )}
              {encrypted && d.cleartext && (
                <Button disabled={cmd.busy} onClick={() => cmd.run("storage.lock", { device: d.path }, "Locked.")}>
                  Lock
                </Button>
              )}
            </>
          )}
        </div>
      </div>
      {unlocking && (
        <Unlock
          busy={cmd.busy}
          onCancel={() => setUnlocking(false)}
          onUnlock={async (passphrase) => {
            if (await cmd.run("storage.unlock", { device: d.path, passphrase }, "Unlocked.")) setUnlocking(false);
          }}
        />
      )}
      <Outcome result={cmd.result} />
    </li>
  );
}

/** A passphrase, handed to the Plugin and kept nowhere: the field is emptied as it is sent. */
function Unlock({ busy, onUnlock, onCancel }: { busy: boolean; onUnlock: (p: string) => void; onCancel: () => void }) {
  const [pass, setPass] = useState("");
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!pass) return;
    const p = pass;
    setPass("");
    onUnlock(p);
  };
  return (
    <form className="unlock" onSubmit={submit}>
      <label className="field">
        <span>Passphrase</span>
        <input type="password" value={pass} onChange={(e) => setPass(e.target.value)} autoComplete="off" autoFocus />
      </label>
      <div className="g-actions">
        <button type="submit" className="btn btn-primary" disabled={!pass || busy}>
          {busy ? "Unlocking…" : "Unlock"}
        </button>
        <Button onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  );
}
