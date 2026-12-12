import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { navigate } from "../router";
import { Button, Chip, Dot, PageHeader, type Tone } from "../ui/ui";
import { Refusal } from "../yoke/wire";
import { useAnswer, useDevice, useDeviceState, useLive } from "../yoke/react";

// What the accounts Plugin answers, as far as this page reads it.
interface User {
  name: string;
  uid: number;
  gid: number;
  full_name: string;
  home: string;
  shell: string;
  primary_group: string;
  groups: string[];
  admin_groups: string[];
  administrator: boolean;
  locked: boolean | null;
  system: boolean;
  protected: boolean;
  current: boolean;
}
interface Group {
  name: string;
  gid: number;
  members: string[];
  primary_members: string[];
  system: boolean;
  protected: boolean;
}
interface Permissions {
  backend?: string;
  allow?: string[];
  protect?: string[];
  always_protected?: string[];
  permissions?: { action: string; result: string; detail?: string }[];
}
interface Plan {
  summary: string;
  steps: string[];
  refused: { code: string; message: string } | null;
  confirm: string | null;
}
interface Key {
  line: number;
  type: string | null;
  fingerprint: string | null;
  comment: string;
  options: string;
  readable: boolean;
}

type Tab = "users" | "groups";

/** The host's user accounts and groups: who logs in, who administers, and their keys. */
export function Accounts() {
  const [tab, setTab] = useState<Tab>(() => (new URLSearchParams(location.search).get("tab") === "groups" ? "groups" : "users"));
  const { link } = useDeviceState();
  const users = useLive<{ sequence?: number; users?: User[] }>("accounts", "accounts.users", "accounts.users")?.users;
  const groups = useLive<{ sequence?: number; groups?: Group[] }>("accounts", "accounts.groups", "accounts.groups")?.groups;
  const perms = useAnswer<Permissions>("accounts", "accounts.permissions").value;
  const shells = useAnswer<{ shells?: string[]; default?: string }>("accounts", "accounts.shells").value;
  const [showSystem, setShowSystem] = useState(false);
  const [filter, setFilter] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  const may = (action: string) => perms?.permissions?.find((p) => p.action === action)?.result === "yes";
  const refusals = (perms?.permissions ?? []).filter((p) => p.result !== "yes");
  const can = { users: may("users"), groups: may("groups"), keys: may("ssh-keys") };

  const f = filter.trim().toLowerCase();
  const shownUsers = useMemo(
    () =>
      (users ?? [])
        .filter((u) => (showSystem || !u.system) && (!f || u.name.toLowerCase().includes(f) || u.full_name.toLowerCase().includes(f)))
        .sort((a, b) => Number(a.system) - Number(b.system) || a.uid - b.uid),
    [users, showSystem, f],
  );
  const shownGroups = useMemo(
    () =>
      (groups ?? [])
        .filter((g) => (showSystem || !g.system) && (!f || g.name.toLowerCase().includes(f) || g.members.some((m) => m.toLowerCase().includes(f))))
        .sort((a, b) => Number(a.system) - Number(b.system) || a.gid - b.gid),
    [groups, showSystem, f],
  );
  const systemCount = tab === "users" ? (users ?? []).filter((u) => u.system).length : (groups ?? []).filter((g) => g.system).length;

  const switchTab = (t: Tab) => {
    setOpen(null);
    setTab(t);
    navigate(t === "groups" ? "/accounts?tab=groups" : "/accounts");
  };

  return (
    <>
      <PageHeader
        title="Accounts"
        subtitle="The people and groups that may log in to this device."
        actions={
          <Button kind="primary" disabled={tab === "users" ? !can.users : !can.groups} onClick={() => setCreating(true)}>
            {tab === "users" ? "New user…" : "New group…"}
          </Button>
        }
      />
      {refusals.length > 0 && (
        <p className="banner">
          <Dot tone="warn" />
          <span>
            Reading is open, but the host will refuse changes to{" "}
            {refusals.map((p) => (p.action === "ssh-keys" ? "SSH keys" : p.action)).join(", ")}: {refusals[0].detail}.{" "}
            {perms?.backend === "shadow-utils" ? "With AccountsService and a polkit rule, or the Core run as a service, the console may change them." : "A polkit rule for the console's account allows it."}
          </span>
        </p>
      )}

      <div className="svc-filters">
        <div role="tablist" className="seg" aria-label="Accounts or groups">
          {(["users", "groups"] as Tab[]).map((t) => (
            <button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => tab !== t && switchTab(t)}>
              {t === "users" ? `Users · ${(users ?? []).filter((u) => showSystem || !u.system).length}` : `Groups · ${(groups ?? []).filter((g) => showSystem || !g.system).length}`}
            </button>
          ))}
        </div>
        <button type="button" className={`chip chip-btn ${showSystem ? "on" : ""}`} aria-pressed={showSystem} onClick={() => setShowSystem((s) => !s)}>
          System {tab} · {systemCount}
        </button>
        <input className="filter" aria-label={`Filter ${tab}`} placeholder={`Filter ${tab}…`} value={filter} onChange={(e) => setFilter(e.target.value)} spellCheck={false} />
      </div>

      <section className={`svc-list ${link !== "attached" ? "stale" : ""}`} aria-label={tab === "users" ? "Users" : "Groups"}>
        {tab === "users" ? (
          <>
            {!users && <p className="muted pad">Reading the accounts…</p>}
            <ul className="svc-items">
              {shownUsers.map((u) => (
                <UserRow key={u.name} u={u} groups={groups ?? []} shells={shells?.shells ?? []} can={can} open={open === u.name} onToggle={() => setOpen((o) => (o === u.name ? null : u.name))} />
              ))}
            </ul>
            {users && shownUsers.length === 0 && <p className="muted pad">No account{f ? " matches" : ""}.</p>}
          </>
        ) : (
          <>
            {!groups && <p className="muted pad">Reading the groups…</p>}
            <ul className="svc-items">
              {shownGroups.map((g) => (
                <GroupRow key={g.name} g={g} users={users ?? []} can={can.groups} open={open === g.name} onToggle={() => setOpen((o) => (o === g.name ? null : g.name))} />
              ))}
            </ul>
            {groups && shownGroups.length === 0 && <p className="muted pad">No group{f ? " matches" : ""}.</p>}
          </>
        )}
      </section>

      {tab === "users" ? (
        <NewUser open={creating} shells={shells?.shells ?? []} defaultShell={shells?.default} onClose={() => setCreating(false)} />
      ) : (
        <NewGroup open={creating} onClose={() => setCreating(false)} />
      )}
    </>
  );
}

/** A command to the accounts Plugin, and what came of it, in words. */
function useCommand() {
  const device = useDevice();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ tone: Tone; text: string } | null>(null);
  const run = async (type: string, input: object, done?: string) => {
    setBusy(true);
    setResult(null);
    try {
      const r = await device.command("accounts", type, input);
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

function initials(u: User) {
  const words = (u.full_name || u.name).split(/[\s._-]+/).filter(Boolean);
  return ((words[0]?.[0] ?? "?") + (words[1]?.[0] ?? "")).toUpperCase();
}

function UserRow({ u, groups, shells, can, open, onToggle }: { u: User; groups: Group[]; shells: string[]; can: { users: boolean; groups: boolean; keys: boolean }; open: boolean; onToggle: () => void }) {
  const tone: Tone = u.locked ? "bad" : u.administrator ? "warn" : u.system ? "idle" : "ok";
  const ref = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (open) ref.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [open]);
  return (
    <li ref={ref} className={`svc-item tone-${tone} ${open ? "open" : ""}`}>
      <button type="button" className="svc-row acc-row" aria-expanded={open} onClick={onToggle}>
        <span className={`avatar ${u.system ? "sys" : ""}`} aria-hidden="true">
          {initials(u)}
        </span>
        <span className="acc-name">
          <span className="mono">{u.name}</span>
          <span className="muted small">{u.full_name || (u.system ? "System account" : "No full name")}</span>
        </span>
        <span className="acc-badges">
          {u.current && <Chip tone="ok">Runs the console</Chip>}
          {u.administrator && (
            <Chip tone="warn">
              <Dot tone="warn" />
              Administrator
            </Chip>
          )}
          {u.locked && (
            <Chip tone="bad">
              <Dot tone="bad" />
              Locked
            </Chip>
          )}
          {u.protected && <Chip>Protected</Chip>}
        </span>
        <span className="mono small muted">uid {u.uid}</span>
        <span className="mono small muted acc-shell" title={u.shell}>
          {u.shell.split("/").pop()}
        </span>
        <span className="chev" aria-hidden="true">
          <svg width="16" height="16" viewBox="0 0 24 24">
            <path d="M6 9l6 6 6-6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </span>
      </button>
      {open && <UserDetail u={u} groups={groups} shells={shells} can={can} />}
    </li>
  );
}

function UserDetail({ u, groups, shells, can }: { u: User; groups: Group[]; shells: string[]; can: { users: boolean; groups: boolean; keys: boolean } }) {
  const cmd = useCommand();
  const [fullName, setFullName] = useState(u.full_name);
  const [shell, setShell] = useState(u.shell);
  const [password, setPassword] = useState("");
  const [planned, setPlanned] = useState<Planned | null>(null);
  const [joining, setJoining] = useState("");
  const editable = can.users && !u.protected;
  const facts: [string, ReactNode][] = [
    ["User id", u.uid],
    ["Primary group", <span className="mono">{u.primary_group} ({u.gid})</span>],
    ["Home", <span className="mono">{u.home}</span>],
    ["Shell", <span className="mono">{u.shell}</span>],
    ["Administers through", u.admin_groups.length ? <span className="mono">{u.admin_groups.join(", ")}</span> : "—"],
    ["Locked", u.locked == null ? "Not known to the console's account" : u.locked ? "Yes" : "No"],
  ];
  const shellChoices = shells.includes(u.shell) ? shells : [u.shell, ...shells];
  const notIn = groups.filter((g) => !u.groups.includes(g.name) && !g.protected).sort((a, b) => a.name.localeCompare(b.name));

  return (
    <div className="svc-expand">
      <dl className="svc-facts">
        {facts.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
      {u.protected && <p className="muted small">This account is protected: the console never changes it, so as never to lock the device or the Core out.</p>}

      {!u.protected && (
        <>
          <div className="acc-forms">
            <form
              className="acc-inline"
              onSubmit={(e: FormEvent) => {
                e.preventDefault();
                cmd.run("accounts.user.full-name.set", { name: u.name, full_name: fullName.trim() }, "Full name changed.");
              }}
            >
              <label className="field">
                <span>Full name</span>
                <input value={fullName} disabled={!editable} onChange={(e) => setFullName(e.target.value)} autoComplete="off" />
              </label>
              <Button type="submit" disabled={!editable || cmd.busy || fullName.trim() === u.full_name}>
                Save
              </Button>
            </form>
            <form
              className="acc-inline"
              onSubmit={(e: FormEvent) => {
                e.preventDefault();
                cmd.run("accounts.user.shell.set", { name: u.name, shell }, "Shell changed.");
              }}
            >
              <label className="field">
                <span>Shell</span>
                <select value={shell} disabled={!editable} onChange={(e) => setShell(e.target.value)}>
                  {shellChoices.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
              </label>
              <Button type="submit" disabled={!editable || cmd.busy || shell === u.shell}>
                Save
              </Button>
            </form>
            <form
              className="acc-inline"
              onSubmit={(e: FormEvent) => {
                e.preventDefault();
                const p = password;
                setPassword("");
                cmd.run("accounts.user.password.set", { name: u.name, password: p }, "Password set.");
              }}
            >
              <label className="field">
                <span>New password</span>
                <input type="password" value={password} disabled={!editable} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" />
              </label>
              <Button type="submit" disabled={!editable || cmd.busy || password.length < 8}>
                Set
              </Button>
            </form>
          </div>
          {editable && password.length > 0 && password.length < 8 && <p className="field-error">At least 8 characters.</p>}

          <div className="acc-groups">
            <h4>Groups</h4>
            <div className="acc-chips">
              {u.groups.map((g) => {
                const primary = g === u.primary_group;
                return (
                  <span key={g} className="chip acc-chip">
                    <span className="mono">{g}</span>
                    {primary ? (
                      <span className="muted small">primary</span>
                    ) : (
                      <button
                        type="button"
                        className="chip-x"
                        aria-label={`Take ${u.name} out of ${g}`}
                        disabled={!can.groups || groups.find((x) => x.name === g)?.protected}
                        onClick={() => setPlanned({ command: "accounts.group.member.set", input: { user: u.name, group: g, member: false }, title: `Take ${u.name} out of ${g}`, action: "Take out" })}
                      >
                        ×
                      </button>
                    )}
                  </span>
                );
              })}
            </div>
            <form
              className="acc-inline"
              onSubmit={(e: FormEvent) => {
                e.preventDefault();
                if (joining) cmd.run("accounts.group.member.set", { user: u.name, group: joining, member: true }, `Added to ${joining}.`).then((ok) => ok && setJoining(""));
              }}
            >
              <label className="field">
                <span>Add to a group</span>
                <select value={joining} disabled={!can.groups} onChange={(e) => setJoining(e.target.value)}>
                  <option value="">Choose a group…</option>
                  {notIn.map((g) => (
                    <option key={g.name} value={g.name}>
                      {g.name}
                    </option>
                  ))}
                </select>
              </label>
              <Button type="submit" disabled={!can.groups || !joining || cmd.busy}>
                Add
              </Button>
            </form>
          </div>

          <div className="acc-actions">
            {u.administrator ? (
              <Button disabled={!editable || cmd.busy} onClick={() => setPlanned({ command: "accounts.user.administrator.set", input: { name: u.name, administrator: false }, title: `Revoke ${u.name}'s administration`, action: "Revoke" })}>
                Revoke administrator…
              </Button>
            ) : (
              <Button disabled={!editable || cmd.busy} onClick={() => cmd.run("accounts.user.administrator.set", { name: u.name, administrator: true }, `${u.name} administers the device.`)}>
                Make administrator
              </Button>
            )}
            {u.locked ? (
              <Button disabled={!editable || cmd.busy} onClick={() => cmd.run("accounts.user.locked.set", { name: u.name, locked: false }, "Unlocked.")}>
                Unlock
              </Button>
            ) : (
              <Button disabled={!editable || cmd.busy} onClick={() => setPlanned({ command: "accounts.user.locked.set", input: { name: u.name, locked: true }, title: `Lock ${u.name}`, action: "Lock" })}>
                Lock…
              </Button>
            )}
            <Button kind="danger" disabled={!editable || cmd.busy} onClick={() => setPlanned({ command: "accounts.user.delete", input: { name: u.name, remove_home: false }, title: `Delete ${u.name}`, action: "Delete", homeChoice: true })}>
              Delete…
            </Button>
          </div>
        </>
      )}
      <SshKeys u={u} can={can.keys && !u.protected} onPlan={setPlanned} />
      <Outcome result={cmd.result} />
      <PlannedCommand planned={planned} onClose={() => setPlanned(null)} />
    </div>
  );
}

function SshKeys({ u, can, onPlan }: { u: User; can: boolean; onPlan: (p: Planned) => void }) {
  const device = useDevice();
  const cmd = useCommand();
  const [answer, setAnswer] = useState<{ keys?: Key[]; file?: string; exists?: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [key, setKey] = useState("");
  const [n, setN] = useState(0);
  useEffect(() => {
    let live = true;
    device
      .query<{ keys?: Key[]; file?: string; exists?: boolean }>("accounts", "accounts.user.ssh-keys", { name: u.name })
      .then((v) => live && (setAnswer(v), setError(null)))
      .catch((e: Error) => live && setError(e.message));
    return () => {
      live = false;
    };
  }, [device, u.name, n]);
  const keys = answer?.keys ?? [];
  return (
    <div className="acc-keys">
      <h4>
        SSH keys {answer?.file && <span className="mono muted small">· {answer.file}</span>}
      </h4>
      {error && <p className="muted small">{cap(error)}.</p>}
      {answer && keys.length === 0 && <p className="muted small">{answer.exists === false ? "No key file: this account logs in with no SSH key." : "No key."}</p>}
      {keys.length > 0 && (
        <ul className="acc-keylist">
          {keys.map((k) => (
            <li key={k.line}>
              <span className="mono small">{k.type ?? "unreadable"}</span>
              <span className="mono small key-fp" title={k.fingerprint ?? ""}>
                {k.fingerprint ?? `line ${k.line}`}
              </span>
              <span className="muted small">{[k.comment, k.options ? `options: ${k.options}` : ""].filter(Boolean).join(" · ")}</span>
              {k.fingerprint && (
                <Button kind="danger" disabled={!can} onClick={() => onPlan({ command: "accounts.user.ssh-key.remove", input: { name: u.name, fingerprint: k.fingerprint }, title: `Remove a key of ${u.name}`, action: "Remove", after: () => setN((x) => x + 1) })}>
                  Remove…
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      <form
        className="acc-inline"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          cmd.run("accounts.user.ssh-key.add", { name: u.name, key: key.trim() }, "Key added.").then((ok) => ok && (setKey(""), setN((x) => x + 1)));
        }}
      >
        <label className="field grow">
          <span>Add a public key</span>
          <input className="mono" value={key} disabled={!can} placeholder="ssh-ed25519 AAAA… comment" onChange={(e) => setKey(e.target.value)} autoComplete="off" spellCheck={false} />
        </label>
        <Button type="submit" disabled={!can || cmd.busy || !/^\S+\s+\S+/.test(key.trim())}>
          Add
        </Button>
      </form>
      <Outcome result={cmd.result} />
    </div>
  );
}

function GroupRow({ g, users, can, open, onToggle }: { g: Group; users: User[]; can: boolean; open: boolean; onToggle: () => void }) {
  const cmd = useCommand();
  const [planned, setPlanned] = useState<Planned | null>(null);
  const [adding, setAdding] = useState("");
  const everyone = [...new Set([...g.primary_members, ...g.members])];
  const candidates = users.filter((u) => !g.members.includes(u.name) && !u.protected).sort((a, b) => Number(a.system) - Number(b.system) || a.name.localeCompare(b.name));
  const editable = can && !g.protected;
  return (
    <li className={`svc-item tone-${g.system ? "idle" : "ok"} ${open ? "open" : ""}`}>
      <button type="button" className="svc-row grp-row" aria-expanded={open} onClick={onToggle}>
        <span className="mono name">{g.name}</span>
        <span className="muted small">{everyone.length ? everyone.join(", ") : "No member"}</span>
        <span className="acc-badges">
          {g.system && <Chip>System</Chip>}
          {g.protected && <Chip>Protected</Chip>}
        </span>
        <span className="mono small muted">gid {g.gid}</span>
        <span className="chev" aria-hidden="true">
          <svg width="16" height="16" viewBox="0 0 24 24">
            <path d="M6 9l6 6 6-6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </span>
      </button>
      {open && (
        <div className="svc-expand">
          <div className="acc-groups">
            <h4>Members</h4>
            <div className="acc-chips">
              {everyone.length === 0 && <span className="muted small">No member.</span>}
              {everyone.map((m) => {
                const primary = g.primary_members.includes(m);
                return (
                  <span key={m} className="chip acc-chip">
                    <span className="mono">{m}</span>
                    {primary && !g.members.includes(m) ? (
                      <span className="muted small">primary group</span>
                    ) : (
                      <button
                        type="button"
                        className="chip-x"
                        aria-label={`Take ${m} out of ${g.name}`}
                        disabled={!editable || users.find((u) => u.name === m)?.protected}
                        onClick={() => setPlanned({ command: "accounts.group.member.set", input: { user: m, group: g.name, member: false }, title: `Take ${m} out of ${g.name}`, action: "Take out" })}
                      >
                        ×
                      </button>
                    )}
                  </span>
                );
              })}
            </div>
            <form
              className="acc-inline"
              onSubmit={(e: FormEvent) => {
                e.preventDefault();
                if (adding) cmd.run("accounts.group.member.set", { user: adding, group: g.name, member: true }, `${adding} added.`).then((ok) => ok && setAdding(""));
              }}
            >
              <label className="field">
                <span>Add a member</span>
                <select value={adding} disabled={!editable} onChange={(e) => setAdding(e.target.value)}>
                  <option value="">Choose an account…</option>
                  {candidates.map((u) => (
                    <option key={u.name} value={u.name}>
                      {u.name}
                      {u.full_name ? ` (${u.full_name})` : ""}
                    </option>
                  ))}
                </select>
              </label>
              <Button type="submit" disabled={!editable || !adding || cmd.busy}>
                Add
              </Button>
            </form>
          </div>
          {g.protected && <p className="muted small">This group is protected: the console never changes it.</p>}
          <div className="acc-actions">
            <Button kind="danger" disabled={!editable || g.primary_members.length > 0} title={g.primary_members.length ? "It is someone's primary group" : undefined} onClick={() => setPlanned({ command: "accounts.group.delete", input: { name: g.name }, title: `Delete the group ${g.name}`, action: "Delete" })}>
              Delete group…
            </Button>
          </div>
          <Outcome result={cmd.result} />
          <PlannedCommand planned={planned} onClose={() => setPlanned(null)} />
        </div>
      )}
    </li>
  );
}

interface Planned {
  command: string;
  input: Record<string, unknown>;
  title: string;
  action: string;
  homeChoice?: boolean;
  after?: () => void;
}

/** A change that cannot be undone at once: asked to the Plugin as a plan first, then confirmed by the name it gives. */
function PlannedCommand({ planned, onClose }: { planned: Planned | null; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const device = useDevice();
  const cmd = useCommand();
  const [plan, setPlan] = useState<Plan | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [typed, setTyped] = useState("");
  const [removeHome, setRemoveHome] = useState(false);
  const id = useId();
  const input = planned ? { ...planned.input, ...(planned.homeChoice ? { remove_home: removeHome } : {}) } : {};

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (planned && !d.open) {
      setTyped("");
      setRemoveHome(false);
      cmd.clear();
      d.showModal();
    } else if (!planned && d.open) d.close();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [planned]);

  useEffect(() => {
    if (!planned) return;
    let live = true;
    setPlan(null);
    setError(null);
    device
      .query<Plan>("accounts", "accounts.plan", { command: planned.command, input })
      .then((p) => live && setPlan(p))
      .catch((e: Error) => live && setError(e instanceof Refusal ? `${e.message} (${e.code})` : e.message));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [planned, removeHome, device]);

  return (
    <dialog ref={ref} className="g dialog dialog-wide" onClose={onClose} aria-labelledby={`${id}-t`}>
      {planned && (
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            const ok = await cmd.run(planned.command, { ...input, ...(plan?.confirm ? { confirm: typed } : {}) }, "Done.");
            if (ok) {
              planned.after?.();
              setTimeout(onClose, 600);
            }
          }}
        >
          <h2 id={`${id}-t`}>{planned.title}</h2>
          {planned.homeChoice && (
            <label className="switch-row">
              <span>Also delete the home folder and everything in it</span>
              <input type="checkbox" checked={removeHome} onChange={(e) => setRemoveHome(e.target.checked)} />
            </label>
          )}
          <div className="plan">
            {!plan && !error && <p className="muted">Asking what it would do…</p>}
            {error && (
              <p className="outcome outcome-bad">
                <Dot tone="bad" /> {error}
              </p>
            )}
            {plan && (
              <>
                <p className="dialog-body">{cap(plan.summary)}.</p>
                {plan.steps.length > 0 && (
                  <ul className="plan-steps">
                    {plan.steps.map((s) => (
                      <li key={s}>{s}</li>
                    ))}
                  </ul>
                )}
                {plan.refused && (
                  <p className="outcome outcome-bad">
                    <Dot tone="bad" /> {cap(plan.refused.message)}.
                  </p>
                )}
              </>
            )}
          </div>
          {plan && !plan.refused && plan.confirm && (
            <label className="field">
              <span>
                Type <span className="mono">{plan.confirm}</span> to confirm
              </span>
              <input value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" spellCheck={false} autoFocus />
            </label>
          )}
          <Outcome result={cmd.result} />
          <div className="g-actions end">
            <Button onClick={onClose}>Cancel</Button>
            {plan && !plan.refused && (
              <button type="submit" className="btn btn-danger" disabled={cmd.busy || (!!plan.confirm && typed !== plan.confirm)}>
                {cmd.busy ? "Working…" : planned.action}
              </button>
            )}
          </div>
        </form>
      )}
    </dialog>
  );
}

const NAME = /^[a-z_][a-z0-9_-]{0,31}$/;

function NewUser({ open, shells, defaultShell, onClose }: { open: boolean; shells: string[]; defaultShell?: string; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const cmd = useCommand();
  const [name, setName] = useState("");
  const [fullName, setFullName] = useState("");
  const [shell, setShell] = useState("");
  const [admin, setAdmin] = useState(false);
  const [password, setPassword] = useState("");
  const id = useId();
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      setName("");
      setFullName("");
      setShell(shells.find((s) => s.endsWith("/bash")) ?? defaultShell ?? "");
      setAdmin(false);
      setPassword("");
      cmd.clear();
      d.showModal();
    } else if (!open && d.open) d.close();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const bad = !NAME.test(name) || (password.length > 0 && password.length < 8);
  return (
    <dialog ref={ref} className="g dialog" onClose={onClose} aria-labelledby={`${id}-t`}>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          if (bad) return;
          const p = password;
          setPassword("");
          const ok = await cmd.run("accounts.user.create", { name, ...(fullName.trim() ? { full_name: fullName.trim() } : {}), ...(shell ? { shell } : {}), administrator: admin, ...(p ? { password: p } : {}) }, `${name} created.`);
          if (ok) setTimeout(onClose, 700);
        }}
      >
        <h2 id={`${id}-t`}>New user</h2>
        <label className="field">
          <span>User name</span>
          <input className="mono" value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" spellCheck={false} autoFocus aria-invalid={name !== "" && !NAME.test(name)} />
        </label>
        {name !== "" && !NAME.test(name) && <p className="field-error">Lower-case letters, digits, "_" and "-", starting with a letter or "_", at most 32.</p>}
        <label className="field">
          <span>Full name, optional</span>
          <input value={fullName} onChange={(e) => setFullName(e.target.value)} autoComplete="off" />
        </label>
        <label className="field">
          <span>Shell</span>
          <select value={shell} onChange={(e) => setShell(e.target.value)}>
            {shells.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Password, optional: without one the account cannot log in with a password</span>
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" />
        </label>
        {password.length > 0 && password.length < 8 && <p className="field-error">At least 8 characters.</p>}
        <label className="switch-row">
          <span>Administrator</span>
          <input type="checkbox" checked={admin} onChange={(e) => setAdmin(e.target.checked)} />
        </label>
        <Outcome result={cmd.result} />
        <div className="g-actions end">
          <Button onClick={onClose}>Cancel</Button>
          <button type="submit" className="btn btn-primary" disabled={bad || cmd.busy}>
            {cmd.busy ? "Creating…" : "Create"}
          </button>
        </div>
      </form>
    </dialog>
  );
}

function NewGroup({ open, onClose }: { open: boolean; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const cmd = useCommand();
  const [name, setName] = useState("");
  const id = useId();
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      setName("");
      cmd.clear();
      d.showModal();
    } else if (!open && d.open) d.close();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  return (
    <dialog ref={ref} className="g dialog" onClose={onClose} aria-labelledby={`${id}-t`}>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          const ok = await cmd.run("accounts.group.create", { name }, `${name} created.`);
          if (ok) setTimeout(onClose, 700);
        }}
      >
        <h2 id={`${id}-t`}>New group</h2>
        <label className="field">
          <span>Group name</span>
          <input className="mono" value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" spellCheck={false} autoFocus />
        </label>
        {name !== "" && !NAME.test(name) && <p className="field-error">Lower-case letters, digits, "_" and "-", starting with a letter or "_", at most 32.</p>}
        <Outcome result={cmd.result} />
        <div className="g-actions end">
          <Button onClick={onClose}>Cancel</Button>
          <button type="submit" className="btn btn-primary" disabled={!NAME.test(name) || cmd.busy}>
            {cmd.busy ? "Creating…" : "Create"}
          </button>
        </div>
      </form>
    </dialog>
  );
}

function cap(s: string): string {
  return s ? s[0].toUpperCase() + s.slice(1) : s;
}
