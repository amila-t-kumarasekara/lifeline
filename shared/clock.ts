// Event clock. Replays run faster than real time; every timestamp in zones, risk packs and
// reports is in *event time*. Devices convert offline with the anchors cached in the risk pack.
export interface EventClock {
  /** real epoch ms when the anchor was set */
  realAnchor: number;
  /** event-time epoch ms at realAnchor */
  simAnchor: number;
  /** event-ms per real-ms (1 = live, 60 = one hour per minute) */
  speed: number;
  paused?: boolean;
}

export const LIVE_CLOCK: EventClock = { realAnchor: 0, simAnchor: 0, speed: 1 };

export function eventNow(c: EventClock | null | undefined, realNow = Date.now()): number {
  if (!c) return realNow;
  if (c.paused) return c.simAnchor;
  return c.simAnchor + (realNow - c.realAnchor) * c.speed;
}

/** Real time at which event time `t` will be reached (for scheduling local notifications). */
export function realTimeOf(c: EventClock | null | undefined, t: number): number {
  if (!c || c.paused) return t;
  return c.realAnchor + (t - c.simAnchor) / c.speed;
}
