import { useCallback, useEffect, useMemo, useState } from "react";
import { currentSession, signOut, type Session } from "./api";
import { Device } from "./yoke/device";
import { DeviceContext } from "./yoke/react";
import { Login } from "./Login";
import { Shell } from "./shell/Shell";

type State = { kind: "loading" } | { kind: "out" } | { kind: "in"; session: Session } | { kind: "broken"; why: string };

export function App() {
  const [state, setState] = useState<State>({ kind: "loading" });
  const signedOut = useCallback(() => setState({ kind: "out" }), []);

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
      return <SignedIn session={state.session} onSignedOut={signedOut} />;
  }
}

/** While a session stands: the device, attached. */
function SignedIn({ session, onSignedOut }: { session: Session; onSignedOut: () => void }) {
  // The device the front runs on. A gateway would give each device a base path of its own.
  const device = useMemo(() => new Device("/v1", async () => (await currentSession()) !== null), []);

  useEffect(() => {
    device.attach();
    const stop = device.subscribe(() => {
      if (device.getState().link === "signed-out") onSignedOut();
    });
    return () => {
      stop();
      device.detach();
    };
  }, [device, onSignedOut]);

  return (
    <DeviceContext.Provider value={device}>
      <Shell
        session={session}
        onSignOut={async () => {
          await signOut().catch(() => {});
          onSignedOut();
        }}
      />
    </DeviceContext.Provider>
  );
}
