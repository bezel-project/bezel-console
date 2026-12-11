import { Card, Chip, PageHeader } from "../ui/ui";
import { useAnswer, useDeviceState, useStream } from "../yoke/react";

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

/** The device at a glance. A first cut: its identity, its CPU live, and each unit's state. */
export function Overview() {
  const { link, units } = useDeviceState();
  const info = useAnswer<SystemInfo>("system-info", "system.info");
  const cpu = useStream<CpuFrame>("hw-monitor", "hw.cpu");
  const stale = link !== "attached";

  return (
    <>
      <PageHeader title="Overview" subtitle={info.value?.os_release?.pretty_name} />
      <div className={`stack ${stale ? "stale" : ""}`} aria-busy={stale}>
        <Card title={<span className="mono">{info.value?.hostname ?? "this device"}</span>}>
          {info.error && <p className="notice">{info.error}</p>}
          <dl className="facts">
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
          </dl>
        </Card>

        <Card title="Units">
          <table className="table">
            <thead>
              <tr>
                <th>Unit</th>
                <th>State</th>
                <th>Condition</th>
              </tr>
            </thead>
            <tbody>
              {Object.values(units)
                .filter((u) => u.declared.kind === "plugin")
                .sort((a, b) => a.declared.identity.localeCompare(b.declared.identity))
                .map((u) => (
                  <tr key={u.declared.identity}>
                    <td className="mono">{u.declared.identity}</td>
                    <td>
                      <Chip tone={u.observed?.state === "Running" ? "ok" : "warn"}>{u.observed?.state ?? "—"}</Chip>
                    </td>
                    <td className="muted">{u.observed?.condition?.line ?? ""}</td>
                  </tr>
                ))}
            </tbody>
          </table>
        </Card>
      </div>
    </>
  );
}
