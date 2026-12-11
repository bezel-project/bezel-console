import type { Session } from "./api";
import { useAnswer, useDeviceState, useStream } from "./yoke/react";
import type { Link } from "./yoke/device";

interface SystemInfo {
  hostname?: string;
  os_release?: { pretty_name?: string };
  kernel_version?: string;
  cpu_brand?: string;
  logical_cpus?: number;
  total_memory_bytes?: number;
}

interface CpuFrame {
  aggregate_usage_percent?: number;
}

const LINK: Record<Link, string> = {
  connecting: "Connecting…",
  attached: "Live",
  reconnecting: "Reconnecting…",
  "signed-out": "Signed out",
};

/**
 * What a person sees once signed in, until the console's pages exist: the device, read through its
 * channel — its identity from `system-info`, its CPU live from `hw-monitor`, and each unit's state.
 */
export function Home({ session, onSignOut }: { session: Session; onSignOut: () => void }) {
  const { link, units, instance } = useDeviceState();
  const info = useAnswer<SystemInfo>("system-info", "system.info");
  const cpu = useStream<CpuFrame>("hw-monitor", "hw.cpu");
  const live = link === "attached";

  return (
    <main className="page">
      <header className="topbar">
        <span className="wordmark-name small">BEZEL</span>
        <span className={`chip ${live ? "chip-live" : "chip-wait"}`} role="status">
          {LINK[link]}
        </span>
        <span className="spacer" />
        <span className="who">
          <span className="mono">{session.account}</span>
        </span>
        <button type="button" className="secondary" onClick={onSignOut}>
          Sign out
        </button>
      </header>

      <section className={`card wide ${live ? "" : "stale"}`} aria-busy={!live}>
        <h2 className="mono">{info.value?.hostname ?? "this device"}</h2>
        {info.error && <p className="notice">{info.error}</p>}
        <dl className="facts">
          <dt>System</dt>
          <dd>{info.value?.os_release?.pretty_name ?? "—"}</dd>
          <dt>Kernel</dt>
          <dd className="mono">{info.value?.kernel_version ?? "—"}</dd>
          <dt>Processor</dt>
          <dd>
            {info.value?.cpu_brand ?? "—"}
            {info.value?.logical_cpus ? ` · ${info.value.logical_cpus} threads` : ""}
          </dd>
          <dt>Memory</dt>
          <dd>{info.value?.total_memory_bytes ? `${(info.value.total_memory_bytes / 2 ** 30).toFixed(1)} GiB` : "—"}</dd>
          <dt>CPU now</dt>
          <dd className="mono">{cpu?.aggregate_usage_percent !== undefined ? `${cpu.aggregate_usage_percent.toFixed(1)} %` : "—"}</dd>
          <dt>Instance</dt>
          <dd>{instance ? (instance.ready ? "ready" : "starting") : "—"}</dd>
        </dl>
      </section>

      <section className={`card wide ${live ? "" : "stale"}`}>
        <h2>Units</h2>
        <table className="table">
          <thead>
            <tr>
              <th>Unit</th>
              <th>Kind</th>
              <th>State</th>
              <th>Condition</th>
            </tr>
          </thead>
          <tbody>
            {Object.values(units)
              .sort((a, b) => a.declared.identity.localeCompare(b.declared.identity))
              .map((u) => (
                <tr key={u.declared.identity}>
                  <td className="mono">{u.declared.identity}</td>
                  <td>{u.declared.kind}</td>
                  <td>{u.observed?.state ?? "—"}</td>
                  <td className="muted">{u.observed?.condition?.line ?? ""}</td>
                </tr>
              ))}
          </tbody>
        </table>
      </section>
    </main>
  );
}
