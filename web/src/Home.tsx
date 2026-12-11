import type { Session } from "./api";

/** What a person sees once signed in, until the console's pages exist. */
export function Home({ session, onSignOut }: { session: Session; onSignOut: () => void }) {
  return (
    <main className="screen">
      <div className="card">
        <span className="wordmark-name small">BEZEL</span>
        <p>
          Signed in as <span className="mono">{session.account}</span>.
        </p>
        <button type="button" className="secondary" onClick={onSignOut}>
          Sign out
        </button>
      </div>
    </main>
  );
}
