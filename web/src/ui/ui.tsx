// The console's shared pieces, in the look of the sign-in page: glass cards, chips, buttons, a table, and the
// confirmation a destructive action asks for.
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import type { Link } from "../yoke/device";

export function Card({ title, actions, children, accent, className = "" }: { title?: ReactNode; actions?: ReactNode; children: ReactNode; accent?: "orange"; className?: string }) {
  return (
    <section className={`g ${accent === "orange" ? "o" : ""} ${className}`}>
      {(title || actions) && (
        <header className="g-head">
          {title && <h2>{title}</h2>}
          {actions && <div className="g-actions">{actions}</div>}
        </header>
      )}
      {children}
    </section>
  );
}

export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: ReactNode; actions?: ReactNode }) {
  return (
    <header className="page-head">
      <div>
        <h1>{title}</h1>
        {subtitle && <p>{subtitle}</p>}
      </div>
      {actions && <div className="g-actions">{actions}</div>}
    </header>
  );
}

export type Tone = "ok" | "warn" | "bad" | "idle";

export function Chip({ tone = "idle", children }: { tone?: Tone; children: ReactNode }) {
  return <span className={`chip chip-${tone}`}>{children}</span>;
}

export function Dot({ tone }: { tone: Tone }) {
  return <span className={`dot dot-${tone}`} aria-hidden="true" />;
}

export const LINK_TONE: Record<Link, Tone> = { connecting: "warn", attached: "ok", reconnecting: "warn", "signed-out": "bad" };
export const LINK_LABEL: Record<Link, string> = { connecting: "Connecting…", attached: "Live", reconnecting: "Reconnecting…", "signed-out": "Signed out" };

export function Button({ kind = "secondary", children, ...rest }: { kind?: "primary" | "secondary" | "danger" } & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button type="button" className={`btn btn-${kind}`} {...rest}>
      {children}
    </button>
  );
}

export function Icon({ d, size = 18 }: { d: string; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <path d={d} fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}

/**
 * A destructive action's confirmation: the person types `expected` (the device's hostname, a user's name)
 * before the action can be taken. The Plugin checks the same word again: this only keeps a slip of the hand
 * from reaching it.
 */
export function Confirm({ open, title, body, expected, action, onConfirm, onClose }: { open: boolean; title: string; body: ReactNode; expected: string; action: string; onConfirm: () => Promise<void> | void; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const id = useId();
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      setTyped("");
      d.showModal();
    } else if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog ref={ref} className="g dialog" onClose={onClose} aria-labelledby={`${id}-t`}>
      <form
        method="dialog"
        onSubmit={async (e) => {
          e.preventDefault();
          if (typed !== expected || busy) return;
          setBusy(true);
          try {
            await onConfirm();
            onClose();
          } finally {
            setBusy(false);
          }
        }}
      >
        <h2 id={`${id}-t`}>{title}</h2>
        <div className="dialog-body">{body}</div>
        <label className="field">
          <span>
            Type <span className="mono">{expected}</span> to confirm
          </span>
          <input value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" spellCheck={false} autoFocus />
        </label>
        <div className="g-actions end">
          <Button onClick={onClose}>Cancel</Button>
          <button type="submit" className="btn btn-danger" disabled={typed !== expected || busy}>
            {busy ? "Working…" : action}
          </button>
        </div>
      </form>
    </dialog>
  );
}
