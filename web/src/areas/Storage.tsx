import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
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
  media?: string | null;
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
  const diskOf = (drive: Drive) => all.find((d) => d.drive === drive.id && d.kind === "disk") ?? all.find((d) => d.path === drive.device);
  // The space of what is mounted from a drive, summed: a filesystem mounted at several places counts once.
  const mountedSpace = (id: string) => {
    let total = 0;
    let free = 0;
    for (const d of onDrive(id)) {
      const f = space.get(d.path) ?? (d.cleartext ? space.get(d.cleartext) : undefined);
      if (f) {
        total += f.total;
        free += f.free;
      }
    }
    return total > 0 ? { total, free } : null;
  };
  const [selected, setSelected] = useState<string | null>(null);
  const [change, setChange] = useState<Planned | null>(null);
  const shown = drives.find((d) => d.id === selected) ?? drives[0];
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
        {drives.length > 0 && (
          <section className="tiles disk-tiles" aria-label="Drives">
            {drives.map((drive) => {
              const disk = diskOf(drive);
              return (
                <DiskTile
                  key={drive.id}
                  drive={drive}
                  disk={disk}
                  parts={onDrive(drive.id).filter((d) => d.kind !== "disk").length}
                  space={mountedSpace(drive.id)}
                  health={health?.health?.find((x) => x.drive === drive.id)}
                  rate={disk ? rates.get(disk.path) : undefined}
                  readOnly={readOnly}
                  system={disk ? holdsSystem(disk) : null}
                  selected={drive.id === shown?.id}
                  onSelect={() => setSelected(drive.id)}
                />
              );
            })}
          </section>
        )}
        {shown && (
          <Partitions
            title={
              <>
                On <span className="mono">{diskOf(shown)?.name ?? shown.id}</span>
              </>
            }
            subtitle={[shown.vendor, shown.model].filter(Boolean).join(" ") || shown.id}
            actions={(() => {
              const disk = diskOf(shown);
              if (readOnly || !disk || holdsSystem(disk)) return null;
              return (
                <>
                  {disk.partition_table && (
                    <Button onClick={() => setChange({ kind: "partition", device: disk.path, size: disk.size })}>New partition…</Button>
                  )}
                  <Button kind="danger" onClick={() => setChange({ kind: "format", device: disk.path })}>
                    Format disk…
                  </Button>
                </>
              );
            })()}
          >
            {onDrive(shown.id)
              .filter((d) => d.kind !== "disk" || onDrive(shown.id).length === 1)
              .map((d) => (
                <DeviceRow key={d.path} d={d} fs={space.get(d.path) ?? (d.cleartext ? space.get(d.cleartext) : undefined)} cleartext={d.cleartext ? byPath.get(d.cleartext) : undefined} system={holdsSystem(d)} readOnly={readOnly} onFormat={() => setChange({ kind: "format", device: d.path })} />
              ))}
          </Partitions>
        )}
        {loose.length > 0 && (
          <Partitions title="Other devices" subtitle="Volumes on no drive of their own: unlocked, logical or in an array.">
            {loose.map((d) => (
              <DeviceRow key={d.path} d={d} fs={space.get(d.path)} system={holdsSystem(d)} readOnly={readOnly} />
            ))}
          </Partitions>
        )}
      </div>
      <PlannedChange change={change} onClose={() => setChange(null)} />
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

/** What a drive is, as a person names it, from its bus, its medium and its kernel name. */
type Kind = "nvme" | "ssd" | "hdd" | "usb" | "sd" | "emmc" | "optical" | "virtual" | "disk";
function kindOf(drive: Drive, disk?: BlockDevice): Kind {
  const bus = (drive.bus ?? "").toLowerCase();
  const media = (drive.media ?? "").toLowerCase();
  const name = disk?.name ?? drive.device?.replace("/dev/", "") ?? "";
  if (media.startsWith("optical") || name.startsWith("sr")) return "optical";
  if (bus === "nvme" || name.startsWith("nvme")) return "nvme";
  if (name.startsWith("mmcblk")) return drive.removable || media.includes("sd") ? "sd" : "emmc";
  if (media.startsWith("flash_sd") || media.startsWith("flash_mmc")) return "sd";
  if (bus === "usb") return "usb";
  if (name.startsWith("vd") || name.startsWith("xvd") || bus === "virtio") return "virtual";
  if (drive.rotational === true) return "hdd";
  if (drive.rotational === false) return "ssd";
  return "disk";
}

const KIND: Record<Kind, { label: string; icon: string }> = {
  nvme: { label: "NVMe", icon: "M2 9h20v6H2zM5 12h.01M8 11h7v2H8zM18 11h2v2h-2z" },
  ssd: { label: "SSD", icon: "M5 3h14v18H5zM8 6h8v5H8zM9 16h6M9 18.5h3" },
  hdd: { label: "HDD", icon: "M5 3h14v18H5zM12 7a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM12 11h.01M15 18l2-2" },
  usb: { label: "USB", icon: "M8 2h8v6H8zM10 4.5h1M13 4.5h1M6 8h12v8a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4z" },
  sd: { label: "SD", icon: "M7 2h8l4 4v16H5V4a2 2 0 0 1 2-2zM9 5v3M12 5v3M15 6v2" },
  emmc: { label: "eMMC", icon: "M7 7h10v10H7zM10 10h4v4h-4zM9 3v4M12 3v4M15 3v4M9 17v4M12 17v4M15 17v4M3 9h4M3 15h4M17 9h4M17 15h4" },
  optical: { label: "Optical", icon: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 10a2 2 0 1 0 0 4 2 2 0 0 0 0-4z" },
  virtual: { label: "Virtual", icon: "M4 6h16v10H4zM8 20h8M12 16v4M9 9l6 4M15 9l-6 4" },
  disk: { label: "Disk", icon: "M3 6h18v12H3zM7 14h.01M11 14h6" },
};

function DiskTile({ drive, disk, parts, space, health, rate, system, readOnly, selected, onSelect }: { drive: Drive; disk?: BlockDevice; parts: number; space: { total: number; free: number } | null; health?: NonNullable<Health["health"]>[number]; rate?: NonNullable<Io["devices"]>[number]; system: string | null; readOnly: boolean; selected: boolean; onSelect: () => void }) {
  const cmd = useCommand();
  const [asking, setAsking] = useState(false);
  const failing = drive.failing || health?.passed === false || health?.pre_eol === "urgent";
  const name = [drive.vendor, drive.model].filter(Boolean).join(" ") || drive.id;
  const life = health?.life_time?.length ? Math.max(...health.life_time) : null;
  const kind = kindOf(drive, disk);
  const usedPct = space ? 100 - (space.free / space.total) * 100 : null;

  return (
    <div className={`g tile disk-tile ${failing ? "o" : ""} ${selected ? "selected" : ""}`}>
      <button type="button" className="disk-hit" aria-pressed={selected} aria-label={`Show what is on ${name}`} onClick={onSelect} />
      <div className="tile-head">
        <span className={`kind kind-${kind}`} title={KIND[kind].label}>
          <svg width="34" height="34" viewBox="0 0 24 24" aria-hidden="true">
            <path d={KIND[kind].icon} fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          <span>{KIND[kind].label}</span>
        </span>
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
      <div className="disk-name">
        <span className="tile-title">{name}</span>
        <span className="muted small">
          <span className="mono">{disk?.name ?? drive.device ?? drive.id}</span>
          {drive.removable ? " · removable" : ""}
          {system ? " · system" : ""}
        </span>
      </div>
      <div className="tile-value">
        <span className="big">{bytes(drive.size)}</span>
        <Chip>
          {parts} partition{parts === 1 ? "" : "s"}
        </Chip>
      </div>
      {space && usedPct !== null && (
        <div className="disk-space">
          <div className="bar">
            <div className={`bar-fill ${space.free / space.total < 0.15 ? "warn" : ""}`} style={{ width: `${usedPct}%` }} />
          </div>
          <span className="muted small">
            {percent(usedPct)} of mounted space used · {bytes(space.free)} free
          </span>
        </div>
      )}
      <div className="tile-lines">
        <span>
          <span className="label">I/O:</span> {rate ? `read ${bytes(rate.read_bps)}/s · write ${bytes(rate.write_bps)}/s · busy ${percent(rate.busy_percent)}` : "—"}
        </span>
        <span>
          {[
            health?.temperature_c != null ? `${health.temperature_c.toFixed(0)} °C` : null,
            health?.power_on_hours != null ? `on for ${duration(health.power_on_hours * 3600)}` : null,
            health?.bad_sectors ? `${health.bad_sectors} bad sectors` : null,
            life !== null ? (life >= 11 ? "past its rated life" : `${(life - 1) * 10}–${life * 10}% of life used`) : null,
            drive.bus ? drive.bus.toUpperCase() : null,
          ]
            .filter(Boolean)
            .join(" · ") || "—"}
        </span>
      </div>
      {!readOnly && !system && (drive.ejectable || drive.can_power_off) && drive.device && (
        <div className="g-actions disk-actions">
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
    </div>
  );
}

/** A list of devices, in the look of the services: a row of column names, then a card for each. */
function Partitions({ title, subtitle, actions, children }: { title: ReactNode; subtitle: string; actions?: ReactNode; children: ReactNode }) {
  return (
    <section className="parts">
      <header className="parts-title">
        <div>
          <h2>{title}</h2>
          <p className="muted small">{subtitle}</p>
        </div>
        {actions && <div className="g-actions">{actions}</div>}
      </header>
      <div className="part-head" aria-hidden="true">
        <span>Partition</span>
        <span>Mounted on</span>
        <span>Space</span>
        <span />
        <span />
      </div>
      <ul className="part-items">{children}</ul>
    </section>
  );
}

function DeviceRow({ d, fs, cleartext, system, readOnly, onFormat }: { d: BlockDevice; fs?: Filesystem; cleartext?: BlockDevice; system: string | null; readOnly: boolean; onFormat?: () => void }) {
  const cmd = useCommand();
  const [open, setOpen] = useState(false);
  const [unlocking, setUnlocking] = useState(false);
  const used = fs ? 100 - fs.free_percent : null;
  const low = fs ? fs.free_percent < SPACE_LOW : false;
  const encrypted = d.usage === "crypto" || d.fstype === "crypto_LUKS";
  const mounted = d.mountpoints.length > 0;
  const mountable = d.usage === "filesystem" && !encrypted;
  const shownMounts = mounted ? d.mountpoints : cleartext?.mountpoints ?? [];
  const tone = low ? "warn" : shownMounts.length > 0 || (encrypted && d.cleartext) ? "ok" : "idle";

  const facts: [string, ReactNode][] = [
    ["Device", <span className="mono">{d.path}</span>],
    ["Size", bytes(d.size)],
  ];
  if (d.fstype) facts.push(["Filesystem", d.fstype]);
  if (d.label) facts.push(["Label", d.label]);
  if (d.uuid) facts.push(["UUID", <span className="mono">{d.uuid}</span>]);
  if (d.partition_type) facts.push(["Partition type", <span className="mono">{d.partition_type}</span>]);
  if (d.partition_table) facts.push(["Partition table", d.partition_table.toUpperCase()]);
  if (fs) facts.push(["Space", `${bytes(fs.total - fs.free)} used of ${bytes(fs.total)}, ${bytes(fs.free)} free`]);
  if (cleartext) facts.push(["Unlocked as", <span className="mono">{cleartext.path}</span>]);
  if (d.read_only) facts.push(["Access", "Read-only"]);
  if (system) facts.push(["Protected", `It ${system}: the console never changes it.`]);

  return (
    <li className={`part-item tone-${tone} ${open ? "open" : ""}`}>
      <div className="part-row" role="button" tabIndex={0} aria-expanded={open} onClick={() => setOpen((o) => !o)} onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), setOpen((o) => !o))}>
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
        <div className="dev-actions" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
          {system ? (
            <Chip>System</Chip>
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
        <span className="chev" aria-hidden="true">
          <svg width="16" height="16" viewBox="0 0 24 24">
            <path d="M6 9l6 6 6-6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </span>
      </div>
      {(unlocking || cmd.result) && (
        <div className="part-extra">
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
        </div>
      )}
      {open && (
        <div className="svc-expand">
          <dl className="svc-facts">
            {facts.map(([k, v]) => (
              <div key={k}>
                <dt>{k}</dt>
                <dd>{v}</dd>
              </div>
            ))}
            {shownMounts.length > 1 && (
              <div>
                <dt>Mounted on</dt>
                <dd className="mono">{shownMounts.join(", ")}</dd>
              </div>
            )}
          </dl>
          {onFormat && !system && !readOnly && d.kind !== "disk" && (
            <div className="g-actions">
              <Button kind="danger" disabled={mounted} title={mounted ? "Unmount it first" : undefined} onClick={onFormat}>
                Format…
              </Button>
              {mounted && <span className="muted small">Unmount it to format it.</span>}
            </div>
          )}
        </div>
      )}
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

// ── Destructive changes, as planned ────────────────────────────────────────

type Planned = { kind: "format"; device: string } | { kind: "partition"; device: string; size: number };
interface PlanAnswer {
  allowed: boolean;
  digest: string;
  confirm: string;
  title: string;
  steps: string[];
  warnings: string[];
  blockers: string[];
}

const FORMAT_TYPES: { id: string; label: string; limit: number }[] = [
  { id: "ext4", label: "ext4 · Linux", limit: 16 },
  { id: "vfat", label: "FAT32 · every system", limit: 11 },
  { id: "exfat", label: "exFAT · large files, every system", limit: 15 },
  { id: "btrfs", label: "Btrfs", limit: 255 },
  { id: "xfs", label: "XFS", limit: 12 },
  { id: "f2fs", label: "F2FS · flash", limit: 512 },
  { id: "ntfs", label: "NTFS · Windows", limit: 128 },
];

/**
 * A format or a new partition, carried out only as planned: the form, then the Plugin's plan of it, read
 * fresh — what it does, what it warns of, what stands in its way — then the device's node typed, and the
 * command sent with the plan's digest. A plan that changed since is refused by the Plugin.
 */
function PlannedChange({ change, onClose }: { change: Planned | null; onClose: () => void }) {
  const device = useDevice();
  const ref = useRef<HTMLDialogElement>(null);
  const [fstype, setFstype] = useState("ext4");
  const [label, setLabel] = useState("");
  const [sizeGiB, setSizeGiB] = useState("");
  const [name, setName] = useState("");
  const [plan, setPlan] = useState<PlanAnswer | null>(null);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ tone: Tone; text: string } | null>(null);
  const id = useId();

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (change && !d.open) {
      setPlan(null);
      setTyped("");
      setResult(null);
      setLabel("");
      setName("");
      setSizeGiB("");
      d.showModal();
    } else if (!change && d.open) d.close();
  }, [change]);

  if (!change) return <dialog ref={ref} className="g dialog" onClose={onClose} />;

  const limit = FORMAT_TYPES.find((f) => f.id === fstype)?.limit ?? 16;
  const size = sizeGiB.trim() ? Math.round(parseFloat(sizeGiB) * 1024 ** 3) : 0;
  const sizeBad = sizeGiB.trim() !== "" && (!isFinite(size) || size <= 0 || (change.kind === "partition" && size > change.size));
  const fields: Record<string, unknown> =
    change.kind === "format" ? { device: change.device, fstype, ...(label ? { label } : {}) } : { device: change.device, ...(size ? { size } : {}), ...(name ? { name } : {}) };
  const action = change.kind === "format" ? "format" : "create_partition";
  const command = change.kind === "format" ? "storage.format" : "storage.partition.create";

  const review = async (e: FormEvent) => {
    e.preventDefault();
    if (sizeBad || label.length > limit) return;
    setBusy(true);
    setResult(null);
    try {
      setPlan(await device.query<PlanAnswer>("storage", "storage.plan", { action, ...fields }));
    } catch (err) {
      setResult({ tone: "bad", text: err instanceof Refusal ? `${err.message} (${err.code})` : String(err) });
    } finally {
      setBusy(false);
    }
  };

  const carryOut = async (e: FormEvent) => {
    e.preventDefault();
    if (!plan || typed !== plan.confirm) return;
    setBusy(true);
    try {
      const r = await device.command("storage", command, { ...fields, plan: plan.digest, confirm: plan.confirm });
      if (r.outcome === "failed") setResult({ tone: "bad", text: r.line || "Refused." });
      else if (r.outcome === "accepted") setResult({ tone: "warn", text: `Still working: ${r.line}. The drive's card changes when it is done.` });
      else {
        setResult({ tone: "ok", text: change.kind === "format" ? "Formatted." : "Partition created." });
        setTimeout(onClose, 900);
      }
    } catch (err) {
      setResult({ tone: "bad", text: err instanceof Refusal ? `${err.message} (${err.code})` : String(err) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <dialog ref={ref} className="g dialog dialog-wide" onClose={onClose} aria-labelledby={`${id}-t`}>
      {!plan ? (
        <form onSubmit={review}>
          <h2 id={`${id}-t`}>
            {change.kind === "format" ? "Format" : "New partition on"} <span className="mono">{change.device}</span>
          </h2>
          {change.kind === "format" ? (
            <>
              <label className="field">
                <span>Filesystem</span>
                <select value={fstype} onChange={(e) => setFstype(e.target.value)}>
                  {FORMAT_TYPES.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span>Label, optional</span>
                <input value={label} maxLength={limit} onChange={(e) => setLabel(e.target.value)} autoComplete="off" spellCheck={false} />
              </label>
              <p className="muted small">At most {limit} characters for {fstype}.</p>
            </>
          ) : (
            <>
              <label className="field">
                <span>Size in GiB, empty for all the free space</span>
                <input inputMode="decimal" value={sizeGiB} aria-invalid={sizeBad} onChange={(e) => setSizeGiB(e.target.value)} autoComplete="off" placeholder={`up to ${bytes(change.size)}`} />
              </label>
              {sizeBad && <p className="field-error">A size above zero, and no larger than the disk.</p>}
              <label className="field">
                <span>Name, optional</span>
                <input value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" spellCheck={false} />
              </label>
              <p className="muted small">It is placed at the first free place on the disk. Format it afterwards to put a filesystem on it.</p>
            </>
          )}
          <Outcome result={result} />
          <div className="g-actions end">
            <Button onClick={onClose}>Cancel</Button>
            <button type="submit" className="btn btn-primary" disabled={busy || sizeBad}>
              {busy ? "Planning…" : "Review"}
            </button>
          </div>
        </form>
      ) : (
        <form onSubmit={carryOut}>
          <h2 id={`${id}-t`}>{cap(plan.title)}</h2>
          <div className="plan">
            {plan.steps.length > 0 && (
              <ul className="plan-steps">
                {plan.steps.map((s) => (
                  <li key={s}>{s}</li>
                ))}
              </ul>
            )}
            {plan.warnings.map((w) => (
              <p key={w} className="outcome outcome-warn">
                <Dot tone="warn" /> {cap(w)}.
              </p>
            ))}
            {plan.blockers.map((b) => (
              <p key={b} className="outcome outcome-bad">
                <Dot tone="bad" /> {cap(b)}.
              </p>
            ))}
          </div>
          {plan.allowed ? (
            <>
              <p className="dialog-body">Everything on it is lost. This cannot be undone.</p>
              <label className="field">
                <span>
                  Type <span className="mono">{plan.confirm}</span> to confirm
                </span>
                <input value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" spellCheck={false} autoFocus />
              </label>
            </>
          ) : (
            <p className="dialog-body">The Plugin will not carry this out.</p>
          )}
          <Outcome result={result} />
          <div className="g-actions end">
            <Button onClick={() => (setPlan(null), setResult(null))} disabled={busy}>
              Back
            </Button>
            {plan.allowed && (
              <button type="submit" className="btn btn-danger" disabled={busy || typed !== plan.confirm}>
                {busy ? "Working…" : change.kind === "format" ? "Format" : "Create partition"}
              </button>
            )}
          </div>
        </form>
      )}
    </dialog>
  );
}

function cap(s: string): string {
  return s ? s[0].toUpperCase() + s.slice(1) : s;
}
