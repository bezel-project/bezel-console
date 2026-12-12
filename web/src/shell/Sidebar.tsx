import type { Session } from "../api";
import { AREAS } from "../areas/areas";
import { follow } from "../router";
import { Dot, Icon, LINK_LABEL, LINK_TONE } from "../ui/ui";
import { useAnswer, useDeviceState } from "../yoke/react";

export function Sidebar({ session, path, onSignOut, open, onNavigate }: { session: Session; path: string; onSignOut: () => void; open: boolean; onNavigate: () => void }) {
  const { link, units } = useDeviceState();
  const info = useAnswer<{ hostname?: string }>("system-info", "system.info");
  const down = Object.values(units).filter((u) => u.observed?.state !== "Running").length;

  return (
    <nav className={`sidebar ${open ? "open" : ""}`} aria-label="Sections">
      <a href="/" className="brand" onClick={(e) => (follow(e), onNavigate())}>
        <Logo />
        <span>Bezel</span>
      </a>

      <div className="device-card">
        <span className="eyebrow">Device</span>
        <div className="device-name">
          <Dot tone={LINK_TONE[link]} />
          <span className="mono">{info.value?.hostname ?? "this device"}</span>
        </div>
        <span className="muted small">{LINK_LABEL[link]}</span>
      </div>

      <div className="nav-group">
        <span className="eyebrow pad">System</span>
        {AREAS.map((a) => {
          const active = a.path === path || (a.path !== "/" && path.startsWith(`${a.path}/`));
          return (
            <a key={a.id} href={a.path} className={`nav-item ${active ? "active" : ""}`} aria-current={active ? "page" : undefined} onClick={(e) => (follow(e), onNavigate())}>
              <Icon d={a.icon} />
              {a.label}
            </a>
          );
        })}
      </div>

      <div className="nav-foot">
        {down > 0 && (
          <a href="/" className="attention" onClick={(e) => (follow(e), onNavigate())}>
            <span className="badge">{down}</span>
            {down === 1 ? "unit is not running" : "units are not running"}
          </a>
        )}
        <div className="user">
          <span className="avatar" aria-hidden="true">
            {session.account.slice(0, 2).toUpperCase()}
          </span>
          <span className="user-name">
            <span className="mono">{session.account}</span>
            <span className="muted small">Administrator</span>
          </span>
          <button type="button" className="link" onClick={onSignOut}>
            Sign out
          </button>
        </div>
      </div>
    </nav>
  );
}

function Logo() {
  return (
    <svg width="30" height="30" viewBox="0 0 30 30" aria-hidden="true">
      <defs>
        <linearGradient id="bz" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#FFB067" />
          <stop offset="1" stopColor="#F2611B" />
        </linearGradient>
      </defs>
      <rect x="2.5" y="2.5" width="25" height="25" rx="8" fill="none" stroke="url(#bz)" strokeWidth="3" />
      <rect x="10" y="10" width="10" height="10" rx="3" fill="#4F8BFF" />
    </svg>
  );
}
