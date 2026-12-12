import { useEffect, useState } from "react";
import type { Session } from "../api";
import { areaOf } from "../areas/areas";
import { Overview } from "../areas/Overview";
import { NotYet } from "../areas/NotYet";
import { Host } from "../areas/Host";
import { Services } from "../areas/Services";
import { Logs } from "../areas/Logs";
import { Storage } from "../areas/Storage";
import { Network } from "../areas/Network";
import { Accounts } from "../areas/Accounts";
import { usePath } from "../router";
import { Sidebar } from "./Sidebar";

/** The console once signed in: the sidebar, and the area the path names. */
export function Shell({ session, onSignOut }: { session: Session; onSignOut: () => void }) {
  const path = usePath();
  const area = areaOf(path);
  const [menu, setMenu] = useState(false);

  useEffect(() => {
    document.title = area ? `${area.label} · Bezel` : "Bezel";
  }, [area]);

  return (
    <div className="shell">
      <button type="button" className="menu-toggle" aria-expanded={menu} aria-label="Sections" onClick={() => setMenu(!menu)}>
        <span />
        <span />
        <span />
      </button>
      <Sidebar session={session} path={path} onSignOut={onSignOut} open={menu} onNavigate={() => setMenu(false)} />
      <main className="content" onClick={() => menu && setMenu(false)}>{!area ? <NotFound /> : area.id === "overview" ? <Overview /> : area.id === "host" ? <Host /> : area.id === "services" ? <Services /> : area.id === "logs" ? <Logs /> : area.id === "storage" ? <Storage /> : area.id === "network" ? <Network /> : area.id === "accounts" ? <Accounts /> : <NotYet area={area} />}</main>
    </div>
  );
}

function NotFound() {
  return (
    <div className="page-head">
      <div>
        <h1>Nothing here</h1>
        <p>This address names no part of the console.</p>
      </div>
    </div>
  );
}
