import { Card, Chip, PageHeader } from "../ui/ui";
import { useDeviceState } from "../yoke/react";
import type { Area } from "./areas";

/** An area whose page is not built yet: what serves it on this device, and how it is doing. */
export function NotYet({ area }: { area: Area }) {
  const { units } = useDeviceState();
  return (
    <>
      <PageHeader title={area.label} subtitle="This area's page is not built yet." />
      <Card title="Served by">
        <table className="table">
          <tbody>
            {area.units.map((id) => {
              const u = units[id]?.observed;
              return (
                <tr key={id}>
                  <td className="mono">{id}</td>
                  <td>{u?.state ? <Chip tone={u.state === "Running" ? "ok" : "warn"}>{u.state}</Chip> : <Chip>absent</Chip>}</td>
                  <td className="muted">{u?.condition?.line ?? ""}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </Card>
    </>
  );
}
