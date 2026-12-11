import { useEffect, useState } from "react";
import { currentSession, signOut, type Session } from "./api";
import { Login } from "./Login";
import { Home } from "./Home";

type State = { kind: "loading" } | { kind: "out" } | { kind: "in"; session: Session } | { kind: "broken"; why: string };

export function App() {
  const [state, setState] = useState<State>({ kind: "loading" });

  useEffect(() => {
    currentSession()
      .then((s) => setState(s ? { kind: "in", session: s } : { kind: "out" }))
      .catch((e: Error) => setState({ kind: "broken", why: e.message }));
  }, []);

  switch (state.kind) {
    case "loading":
      return <div className="screen" aria-busy="true" />;
    case "broken":
      return (
        <div className="screen">
          <p className="notice" role="alert">
            This device's console cannot be reached: {state.why}
          </p>
        </div>
      );
    case "out":
      return <Login onSignedIn={(session) => setState({ kind: "in", session })} />;
    case "in":
      return (
        <Home
          session={state.session}
          onSignOut={async () => {
            await signOut().catch(() => {});
            setState({ kind: "out" });
          }}
        />
      );
  }
}
