// The device in React: one Device for the console, its records as state, a stream's latest value, a
// unit's answer to a question read again when the unit changes.
import { createContext, useContext, useEffect, useState, useSyncExternalStore } from "react";
import type { Device, DeviceState } from "./device";

export const DeviceContext = createContext<Device | null>(null);

export function useDevice(): Device {
  const d = useContext(DeviceContext);
  if (!d) throw new Error("useDevice outside a DeviceContext");
  return d;
}

export function useDeviceState(): DeviceState {
  const d = useDevice();
  return useSyncExternalStore(d.subscribe, d.getState);
}

/** The latest payload of a unit's stream, or null until the first arrives. */
export function useStream<T>(unit: string, stream: string): T | null {
  const d = useDevice();
  const [value, setValue] = useState<T | null>(null);
  useEffect(() => d.listen(unit, stream, (p) => setValue(p as T)), [d, unit, stream]);
  return value;
}

/**
 * A unit's answer to a question: asked when the device is attached and the unit runs, and asked again
 * when the unit starts anew (a new incarnation). Not asked on a clock.
 */
export function useAnswer<T>(unit: string, type: string): { value: T | null; error: string | null } {
  const d = useDevice();
  const { link, units } = useDeviceState();
  const u = units[unit]?.observed;
  const running = link === "attached" && u?.state === "Running";
  const incarnation = u?.incarnation;
  const [value, setValue] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!running) return;
    let live = true;
    d.query<T>(unit, type)
      .then((v) => live && (setValue(v), setError(null)))
      .catch((e: Error) => live && setError(e.message));
    return () => {
      live = false;
    };
  }, [d, unit, type, running, incarnation]);
  return { value, error };
}

/**
 * A figure a unit both answers and streams: the answer first, then each frame of the stream. Where both
 * carry a `sequence`, a frame older than the answer is dropped, so the figure never steps back.
 */
export function useLive<T extends { sequence?: number }>(unit: string, question: string, stream: string): T | null {
  const answer = useAnswer<T>(unit, question).value;
  const frame = useStream<T>(unit, stream);
  if (!frame) return answer;
  if (!answer) return frame;
  return (frame.sequence ?? Infinity) >= (answer.sequence ?? -Infinity) ? frame : answer;
}
