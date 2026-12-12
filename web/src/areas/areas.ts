// The console's areas: where each lives, what it is called, its icon, and the Plugins that serve it.

export interface Area {
  id: string;
  path: string;
  label: string;
  /** An SVG path on a 24×24 grid, stroked. */
  icon: string;
  units: string[];
}

export const AREAS: Area[] = [
  { id: "overview", path: "/", label: "Overview", icon: "M4 4h7v7H4zM13 4h7v4h-7zM13 10h7v10h-7zM4 13h7v7H4z", units: ["system-info", "hw-monitor", "sensors", "processes"] },
  { id: "host", path: "/host", label: "Host", icon: "M4 5h16v10H4zM9 19h6M12 15v4", units: ["host"] },
  { id: "services", path: "/services", label: "Services", icon: "M12 3l8 4.5v9L12 21l-8-4.5v-9zM12 12l8-4.5M12 12v9M12 12L4 7.5", units: ["services"] },
  { id: "logs", path: "/logs", label: "Logs", icon: "M6 3h9l4 4v14H6zM9 10h7M9 14h7M9 18h5", units: ["logs"] },
  { id: "storage", path: "/storage", label: "Storage", icon: "M5 6c0-1.7 3.1-3 7-3s7 1.3 7 3v12c0 1.7-3.1 3-7 3s-7-1.3-7-3zM5 6c0 1.7 3.1 3 7 3s7-1.3 7-3M5 12c0 1.7 3.1 3 7 3s7-1.3 7-3", units: ["storage"] },
  { id: "network", path: "/network", label: "Network", icon: "M12 3v9M5 16v-4h14v4M3 16h4v5H3zM10 16h4v5h-4zM17 16h4v5h-4zM9 3h6v5H9z", units: ["network"] },
  { id: "accounts", path: "/accounts", label: "Accounts", icon: "M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM3 20c0-3.3 2.7-6 6-6s6 2.7 6 6M16 4.5a3.5 3.5 0 0 1 0 6.5M18 14c2 .8 3 3 3 6", units: ["accounts"] },
];

export function areaOf(path: string): Area | undefined {
  return AREAS.find((a) => a.path === path || (a.path !== "/" && path.startsWith(`${a.path}/`)));
}
