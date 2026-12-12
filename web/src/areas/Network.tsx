import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { bytes, dateTime } from "../format";
import { Button, Chip, Confirm, Dot, PageHeader, type Tone } from "../ui/ui";
import { Refusal } from "../yoke/wire";
import { useAnswer, useDevice, useDeviceState, useLive, useStream } from "../yoke/react";

// What the network Plugin answers, as far as this page reads it.
interface NetDevice {
  name: string;
  kind: string;
  state: string;
  mac?: string | null;
  driver?: string | null;
  mtu?: number | null;
  managed?: boolean;
  autoconnect?: boolean;
  carrier?: boolean;
  speed_mbps?: number | null;
  ip4?: string | null;
  ip6?: string | null;
  gw?: string | null;
  dns?: string[];
  ssid?: string | null;
  connection?: string | null;
  connection_uuid?: string | null;
}
interface Link {
  sequence?: number;
  device?: string | null;
  kind?: string;
  rx_bytes_per_s?: number;
  tx_bytes_per_s?: number;
  signal_pct?: number | null;
}
interface Radios {
  networking?: boolean;
  wifi?: boolean;
  wifi_hardware?: boolean;
  wwan?: boolean;
  wwan_hardware?: boolean;
  connectivity?: string;
}
interface AccessPoint {
  bssid: string;
  ssid: string | null;
  security: string;
  signal_pct: number;
  frequency_mhz?: number;
  channel?: number;
  in_use: boolean;
  hidden?: boolean;
}
interface Profile {
  uuid: string;
  id: string;
  kind: string;
  ssid?: string | null;
  security?: string | null;
  autoconnect?: boolean;
  active_on?: string | null;
  last_used_unix?: number | null;
}

/** What a device is, as the badge at the top left of its tile names it. */
const KIND: Record<string, { label: string; icon: string; tone: string }> = {
  ethernet: { label: "Ethernet", icon: "M4 8h16v10H4zM8 18v2M12 18v2M16 18v2M8 11h8", tone: "eth" },
  wifi: { label: "Wi-Fi", icon: "M2 9a15 15 0 0 1 20 0M5 12.5a10 10 0 0 1 14 0M8.5 16a5 5 0 0 1 7 0M12 19.5h.01", tone: "wifi" },
  bluetooth: { label: "Bluetooth", icon: "M7 7l10 10-5 5V2l5 5L7 17", tone: "bt" },
  modem: { label: "Mobile", icon: "M7 2h10v20H7zM11 18h2M9 6h6", tone: "wwan" },
  gsm: { label: "Mobile", icon: "M7 2h10v20H7zM11 18h2M9 6h6", tone: "wwan" },
  bridge: { label: "Bridge", icon: "M3 17h18M6 17V9M18 17V9M3 9c3-4 15-4 18 0M10 17v-5M14 17v-5", tone: "virt" },
  bond: { label: "Bond", icon: "M8 7a4 4 0 1 0 0 10M16 7a4 4 0 1 1 0 10M8 12h8", tone: "virt" },
  vlan: { label: "VLAN", icon: "M4 6h16v4H4zM4 14h16v4H4zM8 10v4M16 10v4", tone: "virt" },
  wireguard: { label: "WireGuard", icon: "M12 3l8 4v5c0 5-3.5 8-8 9-4.5-1-8-4-8-9V7zM9 12l2 2 4-4", tone: "vpn" },
  vpn: { label: "VPN", icon: "M12 3l8 4v5c0 5-3.5 8-8 9-4.5-1-8-4-8-9V7zM9 12l2 2 4-4", tone: "vpn" },
  tun: { label: "Tunnel", icon: "M3 12h18M3 12c0-5 4-8 9-8s9 3 9 8M7 12v8M17 12v8", tone: "vpn" },
};
const kindOf = (k: string) => KIND[k] ?? { label: k ? k[0].toUpperCase() + k.slice(1) : "Device", icon: "M4 6h16v12H4zM8 10h8", tone: "virt" };
/** Shown only when asked: what the host makes for itself, not a way out of it. */
const VIRTUAL = new Set(["loopback", "veth", "dummy", "tun", "macvlan", "ip-tunnel", "wifi-p2p"]);

/** The host's network: its devices and addresses, the radios, the Wi-Fi in range and the saved profiles. */
export function Network() {
  const { link: attach } = useDeviceState();
  const devices = useLive<{ sequence?: number; devices?: NetDevice[] }>("network", "network.devices", "network.devices");
  const status = useLive<{ sequence?: number; phase?: string; connection?: { device?: string } | null }>("network", "network.status", "network.status");
  const link = useLive<Link>("network", "network.link", "network.link");
  const radios = useRadios(devices?.sequence);
  const [showVirtual, setShowVirtual] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);

  const all = devices?.devices ?? [];
  const shown = all.filter((d) => showVirtual || (!VIRTUAL.has(d.kind) && d.managed !== false && d.state !== "unmanaged"));
  const hidden = all.length - shown.length;
  const primary = link?.device ?? status?.connection?.device ?? null;
  const here = all.find((d) => d.ip4 && d.ip4.split("/")[0] === location.hostname)?.name ?? null;
  const focus = shown.find((d) => d.name === selected) ?? shown.find((d) => d.name === primary) ?? shown[0];
  const wifiDevice = all.find((d) => d.kind === "wifi");

  const connectivity: Record<string, [Tone, string]> = {
    full: ["ok", "Online"],
    limited: ["warn", "Limited connectivity"],
    portal: ["warn", "Behind a captive portal"],
    none: ["bad", "Offline"],
    unknown: ["idle", "Connectivity unknown"],
  };
  const [ctone, clabel] = connectivity[radios.value?.connectivity ?? "unknown"] ?? connectivity.unknown;

  return (
    <>
      <PageHeader
        title="Network"
        subtitle="Interfaces, addresses and radios of this device."
        actions={
          <Chip tone={ctone}>
            <Dot tone={ctone} />
            {clabel}
          </Chip>
        }
      />
      <div className={`stack ${attach !== "attached" ? "stale" : ""}`}>
        {!devices && <p className="muted">Reading the network…</p>}
        {shown.length > 0 && (
          <section className="tiles disk-tiles" aria-label="Interfaces">
            {shown.map((d) => (
              <DeviceTile key={d.name} d={d} link={d.name === link?.device ? link : undefined} primary={d.name === primary} here={d.name === here} selected={d.name === focus?.name} onSelect={() => setSelected(d.name)} />
            ))}
          </section>
        )}
        {hidden > 0 || showVirtual ? (
          <button type="button" className="linkish" onClick={() => setShowVirtual((v) => !v)}>
            {showVirtual ? "Hide loopback, virtual and unmanaged devices" : `Show ${hidden} loopback, virtual and unmanaged device${hidden === 1 ? "" : "s"}`}
          </button>
        ) : null}

        {focus && <DevicePanel key={focus.name} d={focus} primary={focus.name === primary} here={focus.name === here} />}

        <div className="cols">
          <RadiosCard radios={radios.value} reload={radios.reload} wifiIsPrimary={all.find((d) => d.name === primary)?.kind === "wifi"} />
        </div>

        {wifiDevice && radios.value?.wifi !== false && <WifiNetworks device={wifiDevice} primary={primary === wifiDevice.name} />}
        <Profiles primary={primary} />
      </div>
    </>
  );
}

/** The radios: asked when the page opens and again whenever the devices change (a radio turned off changes them). */
function useRadios(devicesSeq?: number) {
  const device = useDevice();
  const { link, units } = useDeviceState();
  const running = link === "attached" && units["network"]?.observed?.state === "Running";
  const [value, setValue] = useState<Radios | null>(null);
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!running) return;
    let live = true;
    device.query<Radios>("network", "network.radios").then((v) => live && setValue(v)).catch(() => {});
    return () => {
      live = false;
    };
  }, [device, running, devicesSeq, n]);
  return { value, reload: () => setN((x) => x + 1) };
}

/** A command to the network Plugin, and what came of it, in words. */
function useCommand() {
  const device = useDevice();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ tone: Tone; text: string } | null>(null);
  const run = async (type: string, input: object, done?: string) => {
    setBusy(true);
    setResult(null);
    try {
      const r = await device.command("network", type, input);
      setResult(r.outcome === "failed" ? { tone: "bad", text: r.line || "Refused." } : r.outcome === "accepted" ? { tone: "warn", text: r.line } : { tone: "ok", text: done ?? cap(r.line) });
      return r.outcome !== "failed";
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

function stateOf(d: NetDevice): [Tone, string] {
  switch (d.state) {
    case "activated":
      return ["ok", d.kind === "wifi" && d.ssid ? `Connected · ${d.ssid}` : "Connected"];
    case "disconnected":
      return ["idle", d.carrier === false && d.kind === "ethernet" ? "No cable" : "Disconnected"];
    case "unavailable":
      return ["idle", d.kind === "ethernet" ? "No cable" : "Unavailable"];
    case "unmanaged":
      return ["idle", "Not managed"];
    case "failed":
      return ["bad", "Failed"];
    default:
      return ["warn", cap(d.state.replace(/-/g, " "))];
  }
}

function DeviceTile({ d, link, primary, here, selected, onSelect }: { d: NetDevice; link?: Link; primary: boolean; here: boolean; selected: boolean; onSelect: () => void }) {
  const k = kindOf(d.kind);
  const [tone, label] = stateOf(d);
  const [addr, prefix] = (d.ip4 ?? "").split("/");
  return (
    <div className={`g tile disk-tile ${selected ? "selected" : ""} ${tone === "bad" ? "o" : ""}`}>
      <button type="button" className="disk-hit" aria-pressed={selected} aria-label={`Show ${d.name}`} onClick={onSelect} />
      <div className="tile-head">
        <span className={`kind net-${k.tone}`} title={k.label}>
          <svg width="34" height="34" viewBox="0 0 24 24" aria-hidden="true">
            <path d={k.icon} fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          <span>{k.label}</span>
        </span>
        <Chip tone={tone}>
          {tone !== "idle" && <Dot tone={tone} />}
          {label}
        </Chip>
      </div>
      <div className="disk-name">
        <span className="tile-title mono">{d.name}</span>
        <span className="muted small">{[here ? "you are here" : primary ? "the host's way out" : null, d.connection].filter(Boolean).join(" · ") || " "}</span>
      </div>
      <div className="tile-value">
        {addr ? (
          <span className="big addr">
            {addr}
            <span className="muted">/{prefix}</span>
          </span>
        ) : (
          <span className="big addr muted">No address</span>
        )}
      </div>
      <div className="tile-lines">
        {link ? (
          <span className="traffic">
            <span className="rx">↓ {bytes(link.rx_bytes_per_s)}/s</span>
            <span className="tx">↑ {bytes(link.tx_bytes_per_s)}/s</span>
            {link.signal_pct != null && <Signal pct={link.signal_pct} />}
          </span>
        ) : null}
        <span>{[d.gw ? `gateway ${d.gw}` : null, d.speed_mbps ? speed(d.speed_mbps) : null].filter(Boolean).join(" · ") || (d.mac ? `MAC ${d.mac}` : "—")}</span>
      </div>
    </div>
  );
}

function Signal({ pct }: { pct: number }) {
  const bars = pct >= 75 ? 4 : pct >= 50 ? 3 : pct >= 25 ? 2 : pct > 0 ? 1 : 0;
  return (
    <span className="signal" title={`Signal ${pct}%`} aria-label={`Signal ${pct}%`}>
      {[1, 2, 3, 4].map((b) => (
        <span key={b} className={b <= bars ? "on" : ""} style={{ height: `${b * 25}%` }} />
      ))}
    </span>
  );
}

function speed(mbps: number) {
  return mbps >= 1000 ? `${(mbps / 1000).toFixed(mbps % 1000 ? 1 : 0)} Gb/s` : `${mbps} Mb/s`;
}

/** One device below the tiles: its addresses whole, bringing it up or down, and an Ethernet's IPv4 settings. */
function DevicePanel({ d, primary, here }: { d: NetDevice; primary: boolean; here: boolean }) {
  const cmd = useCommand();
  const [asking, setAsking] = useState(false);
  const up = d.state === "activated";
  const facts: [string, ReactNode][] = [];
  if (d.ip4) facts.push(["IPv4", <span className="mono">{d.ip4}</span>]);
  if (d.ip6) facts.push(["IPv6", <span className="mono">{d.ip6}</span>]);
  if (d.gw) facts.push(["Gateway", <span className="mono">{d.gw}</span>]);
  if (d.dns?.length) facts.push(["DNS", <span className="mono">{d.dns.join(", ")}</span>]);
  if (d.mac) facts.push(["MAC", <span className="mono">{d.mac}</span>]);
  if (d.speed_mbps) facts.push(["Speed", speed(d.speed_mbps)]);
  if (d.mtu) facts.push(["MTU", d.mtu]);
  if (d.driver && d.driver !== "unknown") facts.push(["Driver", <span className="mono">{d.driver}</span>]);
  if (d.connection) facts.push(["Profile", d.connection]);
  facts.push(["Comes up by itself", d.autoconnect ? "Yes" : "No"]);

  return (
    <section className="g host-card dev-panel" aria-label={`${d.name} in detail`}>
      <header className="g-head">
        <h2>
          <span className="mono">{d.name}</span>
        </h2>
        <div className="g-actions">
          {d.managed !== false &&
            (up ? (
              <Button kind="danger" disabled={cmd.busy} onClick={() => (primary || here ? setAsking(true) : cmd.run("network.device.disconnect", { device: d.name }, "Disconnected."))}>
                Disconnect{primary || here ? "…" : ""}
              </Button>
            ) : (
              <Button kind="primary" disabled={cmd.busy || d.state === "unavailable"} onClick={() => cmd.run("network.device.connect", { device: d.name }, "Connecting.")}>
                Connect
              </Button>
            ))}
        </div>
      </header>
      <dl className="svc-facts">
        {facts.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
      <Outcome result={cmd.result} />
      {d.kind === "ethernet" && d.managed !== false && <Ipv4Form d={d} risky={primary || here} />}
      <Confirm
        open={asking}
        title={`Disconnect ${d.name}?`}
        body={here ? "You reach this console through it: the console loses the device until someone brings it up on site." : "The host reaches its network through it: it may lose its way out, and this console with it."}
        expected={d.name}
        action="Disconnect"
        onConfirm={async () => {
          await cmd.run("network.device.disconnect", { device: d.name }, "Disconnected.");
        }}
        onClose={() => setAsking(false)}
      />
    </section>
  );
}

const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;

function Ipv4Form({ d, risky }: { d: NetDevice; risky: boolean }) {
  const cmd = useCommand();
  const [method, setMethod] = useState<"auto" | "manual">("auto");
  const [address, setAddress] = useState(d.ip4 ?? "");
  const [gateway, setGateway] = useState(d.gw ?? "");
  const [dns, setDns] = useState((d.dns ?? []).join(", "));
  const [asking, setAsking] = useState(false);

  const [addr, prefixText] = address.trim().split("/");
  const prefix = prefixText ? Number(prefixText) : NaN;
  const dnsList = dns.split(/[\s,]+/).filter(Boolean);
  const bad =
    method === "manual" &&
    (!IPV4.test(addr ?? "") || !(prefix >= 1 && prefix <= 32) || (gateway.trim() !== "" && !IPV4.test(gateway.trim())) || dnsList.some((x) => !IPV4.test(x)));
  const payload = {
    device: d.name,
    ipv4: method === "auto" ? { method: "auto", dns: dnsList } : { method: "manual", address: addr, prefix, ...(gateway.trim() ? { gateway: gateway.trim() } : {}), dns: dnsList },
  };
  const apply = () => cmd.run("network.ethernet.apply", payload, "Applied.");

  return (
    <form
      className="ipv4"
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        if (bad) return;
        if (risky) setAsking(true);
        else apply();
      }}
    >
      <h3>IPv4 settings</h3>
      {risky && <p className="outcome outcome-warn"><Dot tone="warn" /> The console reaches the device through {d.name}: if the new settings are wrong, it loses the device.</p>}
      <div className="ipv4-grid">
        <label className="field">
          <span>Method</span>
          <select value={method} onChange={(e) => setMethod(e.target.value as "auto" | "manual")}>
            <option value="auto">Automatic (DHCP)</option>
            <option value="manual">Manual</option>
          </select>
        </label>
        <label className="field">
          <span>Address / prefix</span>
          <input className="mono" value={address} disabled={method === "auto"} placeholder="192.168.1.20/24" onChange={(e) => setAddress(e.target.value)} spellCheck={false} />
        </label>
        <label className="field">
          <span>Gateway</span>
          <input className="mono" value={gateway} disabled={method === "auto"} placeholder="192.168.1.1" onChange={(e) => setGateway(e.target.value)} spellCheck={false} />
        </label>
        <label className="field">
          <span>DNS servers</span>
          <input className="mono" value={dns} placeholder="192.168.1.1, 9.9.9.9" onChange={(e) => setDns(e.target.value)} spellCheck={false} />
        </label>
      </div>
      {bad && <p className="field-error">An address with its prefix (1 to 32), and IPv4 addresses for the gateway and the DNS servers.</p>}
      <div className="g-actions">
        <button type="submit" className="btn btn-primary" disabled={bad || cmd.busy}>
          {cmd.busy ? "Applying…" : risky ? "Apply…" : "Apply"}
        </button>
      </div>
      <Outcome result={cmd.result} />
      <Confirm
        open={asking}
        title={`Apply new IPv4 settings to ${d.name}?`}
        body="The console reaches the device through this interface. If the settings are wrong, the device is lost until someone fixes it on site."
        expected={d.name}
        action="Apply"
        onConfirm={async () => {
          await apply();
        }}
        onClose={() => setAsking(false)}
      />
    </form>
  );
}

function RadiosCard({ radios, reload, wifiIsPrimary }: { radios: Radios | null; reload: () => void; wifiIsPrimary: boolean }) {
  const cmd = useCommand();
  const [asking, setAsking] = useState<null | "wifi" | "networking">(null);
  const set = (radio: string, enabled: boolean) => cmd.run("network.radio.set", { radio, enabled }, `${radio === "wifi" ? "Wi-Fi" : radio === "wwan" ? "Mobile broadband" : "Networking"} ${enabled ? "on" : "off"}.`).then(reload);
  const row = (radio: "networking" | "wifi" | "wwan", label: string, on?: boolean, hardware?: boolean, risky?: boolean) => (
    <label className="switch-row">
      <span>
        {label}
        {hardware === false && <span className="muted small"> · held off by a hardware switch</span>}
      </span>
      <input
        type="checkbox"
        role="switch"
        checked={!!on}
        disabled={!radios || cmd.busy || hardware === false}
        onChange={(e) => (!e.target.checked && risky ? setAsking(radio as "wifi" | "networking") : set(radio, e.target.checked))}
      />
    </label>
  );
  return (
    <section className="g host-card">
      <header className="g-head">
        <h2>Radios</h2>
      </header>
      <div className="radios-grid">
        {row("networking", "Networking", radios?.networking, undefined, true)}
        {row("wifi", "Wi-Fi", radios?.wifi, radios?.wifi_hardware, wifiIsPrimary)}
        {row("wwan", "Mobile broadband", radios?.wwan, radios?.wwan_hardware)}
      </div>
      <Outcome result={cmd.result} />
      <Confirm
        open={asking !== null}
        title={asking === "networking" ? "Turn networking off?" : "Turn Wi-Fi off?"}
        body="The host reaches its network through it: this console loses the device until someone turns it on again on site."
        expected="off"
        action="Turn off"
        onConfirm={async () => {
          if (asking) await set(asking, false);
        }}
        onClose={() => setAsking(null)}
      />
    </section>
  );
}

/** The networks in range: the stream asks the manager to scan while this list is on the page. */
function WifiNetworks({ device, primary }: { device: NetDevice; primary: boolean }) {
  const answer = useAnswer<{ access_points?: AccessPoint[] }>("network", "network.access-points").value;
  const scan = useStream<{ access_points?: AccessPoint[] }>("network", "network.scan");
  const profiles = useAnswer<{ profiles?: Profile[] }>("network", "network.profiles").value?.profiles ?? [];
  const cmd = useCommand();
  const [connecting, setConnecting] = useState<AccessPoint | null>(null);
  const [asking, setAsking] = useState(false);

  // One row a network: the strongest of the access points that announce it.
  const networks = useMemo(() => {
    const best = new Map<string, AccessPoint>();
    for (const ap of (scan ?? answer)?.access_points ?? []) {
      if (!ap.ssid) continue;
      const b = best.get(ap.ssid);
      if (!b || ap.in_use || (!b.in_use && ap.signal_pct > b.signal_pct)) best.set(ap.ssid, ap);
    }
    return [...best.values()].sort((a, b) => Number(b.in_use) - Number(a.in_use) || b.signal_pct - a.signal_pct);
  }, [scan, answer]);

  return (
    <section className="parts" aria-label="Wi-Fi networks">
      <header className="parts-title">
        <div>
          <h2>Wi-Fi networks</h2>
          <p className="muted small">In range of {device.name}, kept fresh while this page is open.</p>
        </div>
        <div className="g-actions">
          <Button disabled={cmd.busy} onClick={() => cmd.run("network.wifi.scan", { device: device.name }, "Scanning.")}>
            Scan now
          </Button>
        </div>
      </header>
      <Outcome result={cmd.result} />
      <ul className="part-items">
        {networks.map((ap) => {
          const saved = profiles.find((p) => p.ssid === ap.ssid);
          return (
            <li key={ap.ssid} className={`part-item ${ap.in_use ? "tone-ok" : "tone-idle"}`}>
              <div className="wifi-row">
                <Signal pct={ap.signal_pct} />
                <div className="dev-name">
                  <span>{ap.ssid}</span>
                  <span className="muted small">
                    {[securityLabel(ap.security), ap.frequency_mhz ? (ap.frequency_mhz > 4000 ? "5 GHz" : "2.4 GHz") : null, ap.channel ? `channel ${ap.channel}` : null, saved ? "saved" : null].filter(Boolean).join(" · ")}
                  </span>
                </div>
                <div className="dev-actions">
                  {ap.in_use ? (
                    <>
                      <Chip tone="ok">
                        <Dot tone="ok" />
                        Connected
                      </Chip>
                      <Button kind="danger" disabled={cmd.busy} onClick={() => (primary ? setAsking(true) : cmd.run("network.wifi.disconnect", { device: device.name }, "Disconnected."))}>
                        Disconnect{primary ? "…" : ""}
                      </Button>
                    </>
                  ) : saved ? (
                    <Button disabled={cmd.busy} onClick={() => cmd.run("network.profiles.activate", { uuid: saved.uuid, device: device.name }, `Connected to ${ap.ssid}.`)}>
                      Connect
                    </Button>
                  ) : (
                    <Button disabled={cmd.busy} onClick={() => setConnecting(ap)}>
                      Connect…
                    </Button>
                  )}
                </div>
              </div>
            </li>
          );
        })}
        {networks.length === 0 && <p className="muted pad">No network in range{answer || scan ? "" : " yet"}.</p>}
      </ul>
      <WifiConnect ap={connecting} device={device.name} onClose={() => setConnecting(null)} />
      <Confirm
        open={asking}
        title={`Disconnect ${device.name}?`}
        body="The host reaches its network through this Wi-Fi: this console may lose the device."
        expected={device.name}
        action="Disconnect"
        onConfirm={async () => {
          await cmd.run("network.wifi.disconnect", { device: device.name }, "Disconnected.");
        }}
        onClose={() => setAsking(false)}
      />
    </section>
  );
}

function securityLabel(s: string) {
  return { open: "Open", wep: "WEP", "wpa-psk": "WPA", "wpa2-psk": "WPA2", "wpa3-psk": "WPA3", "wpa-eap": "Enterprise" }[s] ?? s;
}

/** Joining a network not saved yet: its password, handed to the Plugin and kept nowhere here. */
function WifiConnect({ ap, device, onClose }: { ap: AccessPoint | null; device: string; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const cmd = useCommand();
  const [password, setPassword] = useState("");
  const id = useId();
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (ap && !d.open) {
      setPassword("");
      cmd.clear();
      d.showModal();
    } else if (!ap && d.open) d.close();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ap]);
  const needsPassword = ap && ap.security !== "open" && ap.security !== "wpa-eap";
  return (
    <dialog ref={ref} className="g dialog" onClose={onClose} aria-labelledby={`${id}-t`}>
      {ap && (
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            const p = password;
            setPassword("");
            const ok = await cmd.run("network.wifi.connect", { ssid: ap.ssid, security: ap.security, ...(needsPassword ? { password: p } : {}), device, save_profile: true }, `Connected to ${ap.ssid}.`);
            if (ok) setTimeout(onClose, 700);
          }}
        >
          <h2 id={`${id}-t`}>Join {ap.ssid}</h2>
          {ap.security === "wpa-eap" ? (
            <p className="dialog-body">This network asks for an enterprise login (802.1X), which the console does not offer yet.</p>
          ) : needsPassword ? (
            <label className="field">
              <span>Password</span>
              <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="off" autoFocus />
            </label>
          ) : (
            <p className="dialog-body">An open network: anything sent over it can be read by anyone nearby.</p>
          )}
          <Outcome result={cmd.result} />
          <div className="g-actions end">
            <Button onClick={onClose}>Cancel</Button>
            {ap.security !== "wpa-eap" && (
              <button type="submit" className="btn btn-primary" disabled={cmd.busy || (!!needsPassword && password.length < 8)}>
                {cmd.busy ? "Joining…" : "Join"}
              </button>
            )}
          </div>
        </form>
      )}
    </dialog>
  );
}

/** The profiles the manager keeps: what each is, where it is up, and bringing it up, down or forgetting it. */
function Profiles({ primary }: { primary: string | null }) {
  const device = useDevice();
  const { units } = useDeviceState();
  const [n, setN] = useState(0);
  const [list, setList] = useState<Profile[] | null>(null);
  const running = units["network"]?.observed?.state === "Running";
  const devicesSeq = useStream<{ sequence?: number }>("network", "network.devices")?.sequence;
  useEffect(() => {
    if (!running) return;
    let live = true;
    device.query<{ profiles?: Profile[] }>("network", "network.profiles").then((v) => live && setList(v?.profiles ?? [])).catch(() => {});
    return () => {
      live = false;
    };
  }, [device, running, devicesSeq, n]);
  const shown = (list ?? []).filter((p) => p.kind !== "loopback").sort((a, b) => Number(!!b.active_on) - Number(!!a.active_on) || (b.last_used_unix ?? 0) - (a.last_used_unix ?? 0));

  return (
    <section className="parts" aria-label="Saved profiles">
      <header className="parts-title">
        <div>
          <h2>Saved profiles</h2>
          <p className="muted small">The connections the host remembers, the active ones first.</p>
        </div>
      </header>
      <ul className="part-items">
        {shown.map((p) => (
          <ProfileRow key={p.uuid} p={p} risky={!!p.active_on && p.active_on === primary} onChanged={() => setN((x) => x + 1)} />
        ))}
        {list && shown.length === 0 && <p className="muted pad">No saved profile.</p>}
      </ul>
    </section>
  );
}

function ProfileRow({ p, risky, onChanged }: { p: Profile; risky: boolean; onChanged: () => void }) {
  const device = useDevice();
  const cmd = useCommand();
  const [open, setOpen] = useState(false);
  const [settings, setSettings] = useState<Record<string, Record<string, unknown>> | null>(null);
  const [asking, setAsking] = useState<null | "forget" | "down">(null);
  const k = kindOf(p.kind);
  useEffect(() => {
    if (!open || settings) return;
    device
      .query<{ settings?: Record<string, Record<string, unknown>> } & Record<string, unknown>>("network", "network.profile", { uuid: p.uuid })
      .then((v) => setSettings((v?.settings as Record<string, Record<string, unknown>>) ?? (v as unknown as Record<string, Record<string, unknown>>)))
      .catch((e: Error) => setSettings({ error: { message: e.message } }));
  }, [open, settings, device, p.uuid]);
  const act = (type: string, done: string) => cmd.run(type, { uuid: p.uuid }, done).then(onChanged);

  return (
    <li className={`part-item ${p.active_on ? "tone-ok" : "tone-idle"} ${open ? "open" : ""}`}>
      <div className="part-row profile-row" role="button" tabIndex={0} aria-expanded={open} onClick={() => setOpen((o) => !o)} onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), setOpen((o) => !o))}>
        <div className="dev-name">
          <span>{p.id}</span>
          <span className="muted small">{[k.label, p.security ? securityLabel(p.security) : null, p.autoconnect ? "comes up by itself" : null].filter(Boolean).join(" · ")}</span>
        </div>
        <div className="dev-mounts">
          {p.active_on ? <span className="mono small">up on {p.active_on}</span> : <span className="muted small">{p.last_used_unix ? `last used ${dateTime(p.last_used_unix * 1000)}` : "never used"}</span>}
        </div>
        <div className="dev-actions" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
          {p.active_on ? (
            <Button disabled={cmd.busy} onClick={() => (risky ? setAsking("down") : act("network.profiles.deactivate", "Taken down."))}>
              Take down{risky ? "…" : ""}
            </Button>
          ) : (
            <Button disabled={cmd.busy} onClick={() => act("network.profiles.activate", "Brought up.")}>
              Bring up
            </Button>
          )}
          <Button kind="danger" disabled={cmd.busy} onClick={() => setAsking("forget")}>
            Forget…
          </Button>
        </div>
        <span className="chev" aria-hidden="true">
          <svg width="16" height="16" viewBox="0 0 24 24">
            <path d="M6 9l6 6 6-6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </span>
      </div>
      {cmd.result && (
        <div className="part-extra">
          <Outcome result={cmd.result} />
        </div>
      )}
      {open && (
        <div className="svc-expand">
          {!settings ? (
            <p className="muted small">Reading the profile…</p>
          ) : (
            <div className="profile-sections">
              {Object.entries(settings)
                .filter(([, v]) => v && typeof v === "object")
                .map(([section, values]) => (
                  <div key={section}>
                    <h4 className="mono">{section}</h4>
                    <dl className="svc-facts">
                      {Object.entries(values).map(([key, v]) => (
                        <div key={key}>
                          <dt>{key}</dt>
                          <dd className="mono small">{settingText(v)}</dd>
                        </div>
                      ))}
                    </dl>
                  </div>
                ))}
            </div>
          )}
        </div>
      )}
      <Confirm
        open={asking !== null}
        title={asking === "forget" ? `Forget ${p.id}?` : `Take ${p.id} down?`}
        body={
          asking === "forget"
            ? `The host forgets this connection and its secrets.${p.active_on ? " It is up now, and goes down." : ""}${risky ? " The host reaches its network through it: this console may lose the device." : ""}`
            : "The host reaches its network through it: this console may lose the device."
        }
        expected={p.id}
        action={asking === "forget" ? "Forget" : "Take down"}
        onConfirm={async () => {
          if (asking === "forget") await act("network.profiles.forget", "Forgotten.");
          else await act("network.profiles.deactivate", "Taken down.");
        }}
        onClose={() => setAsking(null)}
      />
    </li>
  );
}

/** A setting as the manager holds it; a long list shows its first few. */
function settingText(v: unknown): string {
  if (Array.isArray(v)) return v.length > 4 ? `${v.slice(0, 3).join(", ")} … and ${v.length - 3} more` : v.join(", ") || "—";
  if (v && typeof v === "object") return JSON.stringify(v);
  return String(v);
}

function cap(s: string): string {
  return s ? s[0].toUpperCase() + s.slice(1) : s;
}
