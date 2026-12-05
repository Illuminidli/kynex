import { LM } from "./landmarks.ts";
import type { Point3 } from "./types.ts";

/**
 * Patient-relative segment-length consistency (an anatomical plausibility check).
 *
 * A person's bone lengths do not change during a session, so a world-space segment
 * that suddenly becomes much longer or shorter than THIS person's own recent median
 * means one of its landmarks is mislocated (e.g. a guessed knee behind the other leg).
 *
 * This is a RELIABILITY check, not a correction: flagged joints are reported so the
 * caller can withhold them from measurement. Landmarks are never moved to "fit" a
 * length, because that would make a wrong detection look trustworthy.
 *
 * References are learned per person from the session itself (no population norms),
 * so atypical anatomy is respected; a segment that is never observed is never checked.
 * The tolerance is a provisional engineering value, not a clinical threshold.
 */

/** Segments checked, in world metres. Shoulder/pelvis/torso-side segments act as
 * confirming segments so a proximal joint is not blamed for a distal error. */
export const BODY_SEGMENTS: readonly (readonly [number, number])[] = [
  [LM.leftShoulder, LM.rightShoulder],
  [LM.leftHip, LM.rightHip],
  [LM.leftShoulder, LM.leftHip],
  [LM.rightShoulder, LM.rightHip],
  [LM.leftShoulder, LM.leftElbow],
  [LM.leftElbow, LM.leftWrist],
  [LM.rightShoulder, LM.rightElbow],
  [LM.rightElbow, LM.rightWrist],
  [LM.leftHip, LM.leftKnee],
  [LM.leftKnee, LM.leftAnkle],
  [LM.rightHip, LM.rightKnee],
  [LM.rightKnee, LM.rightAnkle],
];

export interface SegmentGuardOptions {
  /** Max |ln(length / reference)| before a segment is inconsistent. Default ln(1.35) (±35 %). */
  tolerance?: number;
  /** Consistent samples a segment needs before it is checked. Default 15 (~0.5 s at 30 fps). */
  minSamples?: number;
  /** Samples kept for the reference median. Default 60. */
  window?: number;
  /** Visibility both endpoints need for a sample to teach the reference. Default 0.5. */
  learnVisibility?: number;
}

type SegStatus = "ok" | "bad" | "unknown";

export class SegmentLengthGuard {
  private samples: number[][] = BODY_SEGMENTS.map(() => []);
  private readonly tolerance: number;
  private readonly minSamples: number;
  private readonly window: number;
  private readonly learnVisibility: number;

  constructor(o: SegmentGuardOptions = {}) {
    this.tolerance = o.tolerance ?? Math.log(1.35);
    this.minSamples = o.minSamples ?? 15;
    this.window = o.window ?? 60;
    this.learnVisibility = o.learnVisibility ?? 0.5;
  }

  /** Current reference length for segment s (median of samples), or null while learning. */
  reference(s: number): number | null {
    const v = this.samples[s]!;
    if (v.length < this.minSamples) return null;
    const sorted = [...v].sort((a, b) => a - b);
    const m = sorted.length >> 1;
    return sorted.length % 2 ? sorted[m]! : (sorted[m - 1]! + sorted[m]!) / 2;
  }

  /**
   * Check one frame. `observed[i]` says landmark i passed the caller's other reliability
   * checks (on screen, visible, not a temporal outlier); only observed landmarks are used.
   * Returns the landmark indices whose segments contradict this person's own lengths.
   */
  check(world: readonly Point3[], observed: readonly boolean[]): Set<number> {
    const status: SegStatus[] = BODY_SEGMENTS.map(([a, b], s) => {
      const p = world[a], q = world[b];
      if (!observed[a] || !observed[b] || !p || !q) return "unknown";
      const len = Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z);
      if (!Number.isFinite(len) || len <= 0) return "bad";
      const ref = this.reference(s);
      const ok = ref === null || Math.abs(Math.log(len / ref)) <= this.tolerance;
      // Learn only from consistent, clearly visible samples, so errors cannot drift the reference.
      if (ok && (p.visibility ?? 1) >= this.learnVisibility && (q.visibility ?? 1) >= this.learnVisibility) {
        const v = this.samples[s]!;
        v.push(len);
        if (v.length > this.window) v.shift();
      }
      return ref === null ? "unknown" : ok ? "ok" : "bad";
    });

    const touching = (j: number) => BODY_SEGMENTS.flatMap(([a, b], s) => (a === j || b === j ? [s] : []));
    const flagged = new Set<number>();
    // Pass 1: a joint whose every checked segment is inconsistent (at least two) is the culprit.
    const culprit = new Set<number>();
    for (const j of new Set(BODY_SEGMENTS.flat())) {
      const st = touching(j).map((s) => status[s]);
      if (st.filter((x) => x === "bad").length >= 2 && !st.includes("ok")) culprit.add(j);
    }
    for (const j of culprit) flagged.add(j);
    // Pass 2: an inconsistent segment not explained by a culprit blames each endpoint that has
    // no consistent segment vouching for it (e.g. a mislocated wrist at the end of the forearm).
    BODY_SEGMENTS.forEach(([a, b], s) => {
      if (status[s] !== "bad" || culprit.has(a) || culprit.has(b)) return;
      for (const j of [a, b]) if (!touching(j).some((t) => status[t] === "ok")) flagged.add(j);
    });
    return flagged;
  }

  reset(): void {
    this.samples = BODY_SEGMENTS.map(() => []);
  }
}
