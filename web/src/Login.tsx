import { useState, type FormEvent } from "react";
import { Refusal, signIn, type Session } from "./api";

/** What a person is told when signing in is refused: never which half of the credential was wrong. */
function explain(e: unknown): string {
  if (e instanceof Refusal) {
    switch (e.code) {
      case "auth.invalid":
        return "The user name or the password is not accepted.";
      case "auth.unavailable":
        return "This device cannot check sign-ins right now. Try again later.";
      case "portal.busy":
        return "Too many sign-ins at once. Try again shortly.";
    }
    return e.message;
  }
  return "This device cannot be reached.";
}

export function Login({ onSignedIn }: { onSignedIn: (s: Session) => void }) {
  const [account, setAccount] = useState("");
  const [password, setPassword] = useState("");
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    if (!account.trim() || !password) {
      setError("Enter a user name and a password.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      onSignedIn(await signIn(account.trim(), password));
    } catch (err) {
      setError(explain(err));
      setPassword("");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="screen">
      <div className="login">
        <section className="login-brand">
          <div className="wordmark">
            <span className="wordmark-name">BEZEL</span>
            <span className="wordmark-sub">CONSOLE</span>
          </div>
          <p>Administer this device from the browser: its host, services, logs, storage, network and accounts.</p>
        </section>

        <form className="login-form" onSubmit={submit} noValidate>
          <h1>
            <LockIcon />
            Sign in
          </h1>

          <label className="field">
            User name
            <input
              name="username"
              autoComplete="username"
              autoCapitalize="none"
              spellCheck={false}
              autoFocus
              required
              value={account}
              onChange={(e) => setAccount(e.target.value)}
            />
          </label>

          <label className="field">
            Password
            <span className="field-pw">
              <input
                name="password"
                type={show ? "text" : "password"}
                autoComplete="current-password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
              <button
                type="button"
                className="eye"
                aria-label={show ? "Hide password" : "Show password"}
                aria-pressed={show}
                onClick={() => setShow(!show)}
              >
                <EyeIcon open={!show} />
              </button>
            </span>
          </label>

          <p className="login-error" role="alert" aria-live="assertive" hidden={!error}>
            {error}
          </p>

          <button type="submit" className="primary" disabled={busy}>
            {busy ? "Signing in…" : "Log in"}
          </button>

          <p className="login-note">Accounts are checked by this device (PAM). Anyone who signs in can administer it.</p>
        </form>

        <div className="glow" aria-hidden="true" />
      </div>
    </main>
  );
}

function LockIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true">
      <rect x="5" y="10.5" width="14" height="10" rx="2.5" fill="none" stroke="currentColor" strokeWidth="1.8" />
      <path d="M8 10.5V8a4 4 0 0 1 8 0v2.5" fill="none" stroke="currentColor" strokeWidth="1.8" />
      <circle cx="12" cy="15.5" r="1.3" fill="currentColor" />
    </svg>
  );
}

function EyeIcon({ open }: { open: boolean }) {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z" fill="none" stroke="currentColor" strokeWidth="1.7" />
      <circle cx="12" cy="12" r="2.8" fill="currentColor" />
      {!open && <path d="M4 4l16 16" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />}
    </svg>
  );
}
