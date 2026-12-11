// A device, as Bezel Console sees it: one attachment to the device's channel, the records the Core keeps
// about it (the instance, the channel, each unit), and the operations on its units.
//
// The console always addresses "a device", even when there is one: today it is the device the front runs
// on, at `/v1`; a gateway later gives each device a base path of its own, and nothing here changes.
//
// Nothing polls. Attaching opens the live WebSocket: its first frame is the opening picture, then events;
// a record is read again when an event names it. A stream is a binary WebSocket of its own. When the
// attachment closes, the device says so at once (no stale picture shown as live), asks the front whether
// the session still stands, and attaches again if it does.
import { Refusal, decode, encode, request, socketUrl } from "./wire";

export type Link = "connecting" | "attached" | "reconnecting" | "signed-out";

export interface Condition {
  grade?: number;
  line?: string;
  since?: string;
}

export interface UnitRecord {
  declared: { identity: string; kind: string };
  observed?: { state?: string; incarnation?: string; since?: string; condition?: Condition; streams?: string[] };
  addressed?: { streams?: string[]; commands?: string[]; queries?: string[] };
}

export interface ChannelRecord {
  declared: { name: string; projection?: string; addressClass?: string; clients?: string };
  observed?: { attached?: boolean; suspended?: boolean; grade?: string };
}

export interface InstanceRecord {
  ready?: boolean;
  stopping?: boolean;
  since?: string;
}

interface Picture {
  instance?: InstanceRecord;
  unit?: UnitRecord;
  channel?: ChannelRecord;
}

export interface DeviceState {
  link: Link;
  instance: InstanceRecord | null;
  channel: ChannelRecord | null;
  units: Record<string, UnitRecord>;
}

export type Outcome = "done" | "accepted" | "failed";
type StreamListener = (payload: unknown, sequence: bigint) => void;

interface Delivery {
  listeners: Set<StreamListener>;
  socket: WebSocket | null;
  id: string | null;
}

const BACKOFF_MS = [500, 1000, 2000, 4000, 8000];

export class Device {
  private state: DeviceState = { link: "connecting", instance: null, channel: null, units: {} };
  private watchers = new Set<() => void>();
  private socket: WebSocket | null = null;
  private wanted = false;
  private attempts = 0;
  private retry: ReturnType<typeof setTimeout> | undefined;
  private deliveries = new Map<string, Delivery>();

  /**
   * @param base where the device's projection is reached, `/v1` for the device the front runs on
   * @param signedIn asks the front whether the session still stands
   */
  constructor(
    readonly base: string,
    private signedIn: () => Promise<boolean>,
  ) {}

  // ── the records ───────────────────────────────────────────────────────────

  getState = (): DeviceState => this.state;

  subscribe = (watcher: () => void): (() => void) => {
    this.watchers.add(watcher);
    return () => this.watchers.delete(watcher);
  };

  private set(change: Partial<DeviceState>) {
    this.state = { ...this.state, ...change };
    this.watchers.forEach((w) => w());
  }

  private apply(records: Picture[]) {
    const units = { ...this.state.units };
    let { instance, channel } = this.state;
    for (const r of records) {
      if (r.unit) units[r.unit.declared.identity] = r.unit;
      if (r.channel) channel = r.channel;
      if (r.instance) instance = r.instance;
    }
    this.set({ units, instance, channel });
  }

  private async reread(kind: string, identity?: string) {
    try {
      const r = await request<{ read?: { records?: Picture[] } }>(this.base, "read", {
        read: identity ? { kind, identity } : { kind },
      });
      this.apply(r.read?.records ?? []);
    } catch {
      // The next event about the subject reads it again.
    }
  }

  // ── the attachment ────────────────────────────────────────────────────────

  /** Attaches, and stays attached while the session stands. */
  attach() {
    this.wanted = true;
    if (this.socket) return;
    const ws = new WebSocket(socketUrl(`${this.base}/events`));
    this.socket = ws;
    ws.onmessage = (ev) => {
      const frame = JSON.parse(ev.data as string);
      if (frame.opening) {
        this.attempts = 0;
        this.state = { ...this.state, units: {} };
        this.set({ link: "attached" });
        this.apply(frame.opening.picture?.records ?? []);
        this.reopenStreams();
      } else if (frame.event?.subject?.kind) {
        const { kind, identity } = frame.event.subject;
        this.reread(kind, identity);
      }
    };
    ws.onclose = async () => {
      if (this.socket === ws) this.socket = null;
      if (!this.wanted) return;
      this.set({ link: "reconnecting" });
      if (!(await this.signedIn().catch(() => true))) {
        this.detach();
        this.set({ link: "signed-out" });
        return;
      }
      this.retry = setTimeout(() => this.attach(), BACKOFF_MS[Math.min(this.attempts++, BACKOFF_MS.length - 1)]);
    };
  }

  /** Lets the attachment go and forgets what it showed. */
  detach() {
    this.wanted = false;
    clearTimeout(this.retry);
    this.socket?.close();
    this.socket = null;
    for (const d of this.deliveries.values()) d.socket?.close();
    this.deliveries.clear();
    this.state = { link: "connecting", instance: null, channel: null, units: {} };
    this.watchers.forEach((w) => w());
  }

  // ── the operations ────────────────────────────────────────────────────────

  /** Asks a unit a question; the answer is the unit's JSON. */
  async query<T>(unit: string, type: string, input?: unknown): Promise<T | null> {
    const r = await request<{ query?: { payload?: string } }>(this.base, "query", {
      query: { unit, type, ...(input === undefined ? {} : { payload: encode(input) }) },
    });
    return decode<T>(r.query?.payload);
  }

  /** Tells a unit to do something; its acknowledgement says what became of it. */
  async command(unit: string, type: string, input?: unknown): Promise<{ outcome: Outcome; line: string }> {
    const r = await request<{ command?: { outcome?: string; line?: string } }>(this.base, "command", {
      command: { unit, type, ...(input === undefined ? {} : { payload: encode(input) }) },
    });
    const outcome = (r.command?.outcome ?? "").replace("OUTCOME_", "").toLowerCase();
    return { outcome: outcome === "done" || outcome === "accepted" ? outcome : "failed", line: r.command?.line ?? "" };
  }

  // ── streams ───────────────────────────────────────────────────────────────
  // One delivery per stream, shared by everything listening to it. A delivery ends with the attachment,
  // so each is taken again when the device attaches again.

  /** Listens to a unit's stream; returns the function that stops listening. */
  listen(unit: string, stream: string, listener: StreamListener): () => void {
    const key = `${unit}\u0000${stream}`;
    let d = this.deliveries.get(key);
    if (!d) {
      d = { listeners: new Set(), socket: null, id: null };
      this.deliveries.set(key, d);
    }
    d.listeners.add(listener);
    if (d.listeners.size === 1 && this.state.link === "attached") this.openStream(unit, stream, d);
    return () => {
      const cur = this.deliveries.get(key);
      if (!cur) return;
      cur.listeners.delete(listener);
      if (cur.listeners.size > 0) return;
      cur.socket?.close();
      if (cur.id) request(this.base, "stream.unsubscribe", { streamUnsubscribe: { delivery: cur.id } }).catch(() => {});
      this.deliveries.delete(key);
    };
  }

  private reopenStreams() {
    for (const [key, d] of this.deliveries) {
      const [unit, stream] = key.split("\u0000");
      d.socket?.close();
      d.socket = null;
      d.id = null;
      this.openStream(unit, stream, d);
    }
  }

  private async openStream(unit: string, stream: string, d: Delivery) {
    try {
      const r = await request<{ streamSubscribe?: { delivery: string; path?: string; flowing?: boolean } }>(
        this.base,
        "stream.subscribe",
        { streamSubscribe: { unit, stream } },
      );
      const s = r.streamSubscribe;
      if (!s?.path || d.listeners.size === 0) return;
      d.id = s.delivery;
      const ws = new WebSocket(socketUrl(s.path));
      ws.binaryType = "arraybuffer";
      ws.onmessage = (ev) => {
        // A frame: the sequence (8 bytes, little-endian), 8 bytes more, then the unit's JSON.
        const buf = ev.data as ArrayBuffer;
        const sequence = new DataView(buf).getBigUint64(0, true);
        const payload = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 16)));
        d.listeners.forEach((l) => l(payload, sequence));
      };
      d.socket = ws;
      // Subscribing first and starting second misses nothing; a stream already flowing needs no start.
      if (!s.flowing) await request(this.base, "stream.start", { streamStart: { unit, stream } });
    } catch (e) {
      if (!(e instanceof Refusal)) throw e;
      // Not granted, or the unit is away: the next attachment tries again.
    }
  }
}
