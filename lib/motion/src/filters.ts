import { SegmentLengthGuard, type SegmentGuardOptions } from "./anatomy.ts";
import type { Point3, PoseFrame } from "./types.ts";

/**
 * One Euro filter (Casiez, Roussel & Vogel, CHI 2012): low jitter when still,
 * low lag when moving. Public-domain algorithm, implemented from the paper.
 */
class OneEuro {
  private xPrev: number | null = null;
  private dxPrev = 0;
  private tPrev = 0;
  private readonly minCutoff: number;
  private readonly beta: number;
  private readonly dCutoff: number;

  constructor(minCutoff: number, beta: number, dCutoff = 1) {
    this.minCutoff = minCutoff;
    this.beta = beta;
    this.dCutoff = dCutoff;
  }

  private static alpha(cutoff: number, dt: number): number {
    const tau = 1 / (2 * Math.PI * cutoff);
    return 1 / (1 + tau / dt);
  }

  filter(x: number, tMs: number): number {
    if (!Number.isFinite(x)) return x;
    if (this.xPrev === null) {
      this.xPrev = x;
      this.tPrev = tMs;
      return x;
    }
    const dt = Math.max((tMs - this.tPrev) / 1000, 1e-3);
    const dx = (x - this.xPrev) / dt;
    const aD = OneEuro.alpha(this.dCutoff, dt);
    const dxHat = aD * dx + (1 - aD) * this.dxPrev;
    const cutoff = this.minCutoff + this.beta * Math.abs(dxHat);
    const a = OneEuro.alpha(cutoff, dt);
    const xHat = a * x + (1 - a) * this.xPrev;
    this.xPrev = xHat;
    this.dxPrev = dxHat;
    this.tPrev = tMs;
    return xHat;
  }
}

export interface SmootherOptions {
  minCutoff?: number;
  beta?: number;
  /**
   * Reject implausible frame-to-frame landmark jumps (default OFF). Experimental: it has only
   * synthetic evidence so far, and every extra rejection layer costs tracking continuity on real
   * cameras. Enable only once real recordings show it removes more bad angles than good frames.
   */
  temporalGuard?: boolean;
  /** Patient-relative bone-length consistency check (default OFF; same evidence rule as above). */
  segmentGuard?: boolean | SegmentGuardOptions;
}

/** Smooths every coordinate of every landmark of a pose stream. */
export class PoseSmoother {
  private filters = new Map<string, OneEuro>();
  private readonly minCutoff: number;
  private readonly beta: number;
  private readonly segments: SegmentLengthGuard | null;
  private readonly temporalGuard: boolean;

  constructor(opts: SmootherOptions = {}) {
    this.minCutoff = opts.minCutoff ?? 1.2;
    this.beta = opts.beta ?? 2;
    this.temporalGuard = opts.temporalGuard ?? false;
    const g = opts.segmentGuard ?? false;
    this.segments = g === false ? null : new SegmentLengthGuard(g === true ? {} : g);
  }

  private f(key: string): OneEuro {
    let v = this.filters.get(key);
    if (!v) {
      v = new OneEuro(this.minCutoff, this.beta);
      this.filters.set(key, v);
    }
    return v;
  }

  private lastT: number | null = null;
  private observed = new Map<number, { image: Point3; world: Point3; t: number }>();
  private pending = new Map<number, { image: Point3; world: Point3; t: number }>();

  /** Reject extreme image-space jumps over a short interval. The image bound
   * (~0.25 of the frame in one 30 fps frame, ~7 frame-widths/s) is beyond
   * plausible body-part speed, so it rejects on its own: a 2D teleport whose
   * world landmark stays put would otherwise still reach image-space fault and
   * framing checks. World-only changes remain accepted (world z is noisy).
   * A second spatially consistent observation permits reacquisition. These
   * conservative engineering guards are provisional, not clinical thresholds.
   */
  private accepts(i: number, p: Point3, q: Point3, t: number, aspect: number): boolean {
    const prev = this.observed.get(i);
    const d2 = (a: Point3, b: Point3) => Math.hypot((a.x - b.x) * aspect, a.y - b.y);
    const d3 = (a: Point3, b: Point3) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
    const dt = prev ? t - prev.t : Infinity;
    const jump = !!prev && dt > 0 && dt <= 150 &&
      d2(p, prev.image) > 0.18 + 2 * dt / 1000;
    if (jump) {
      const candidate = this.pending.get(i);
      const confirmed = !!candidate && t > candidate.t && t - candidate.t <= 150 &&
        d2(p, candidate.image) < 0.10 && d3(q, candidate.world) < 0.18;
      if (!confirmed) {
        this.pending.set(i, { image: { ...p }, world: { ...q }, t });
        return false;
      }
      this.clearJoint(i);
    }
    this.pending.delete(i);
    this.observed.set(i, { image: { ...p }, world: { ...q }, t });
    return true;
  }

  private clearJoint(i: number): void {
    for (const prefix of ["i", "w"]) {
      for (const axis of ["x", "y", "z"]) this.filters.delete(`${prefix}${i}${axis}`);
    }
  }

  private smoothPoint(prefix: string, i: number, p: Point3, t: number): Point3 {
    return {
      x: this.f(`${prefix}${i}x`).filter(p.x, t),
      y: this.f(`${prefix}${i}y`).filter(p.y, t),
      z: this.f(`${prefix}${i}z`).filter(p.z, t),
      visibility: p.visibility,
    };
  }

  apply(frame: PoseFrame): PoseFrame {
    // A restarted camera, or a long gap with no detections, must not reuse
    // stale filter state. 500 ms is a recovery guard, not a clinical threshold.
    if (this.lastT !== null && (frame.t <= this.lastT || frame.t - this.lastT > 500)) this.reset();
    this.lastT = frame.t;
    const image: Point3[] = [];
    const world: Point3[] = [];
    const usable = (p: Point3 | undefined): p is Point3 =>
      !!p && Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z) &&
      Number.isFinite(p.visibility ?? 1) && (p.visibility ?? 1) >= 0.2;
    const n = Math.max(33, frame.image.length, frame.world.length);
    const aspect = Number.isFinite(frame.aspect) && frame.aspect > 0 ? frame.aspect : 1;
    // Pass 1 — per-landmark checks on RAW coordinates, before smoothing (otherwise an
    // off-screen joint can still appear inside the frame and contaminate the next angle).
    // Matches the existing hiddenLandmarks boundary and visibility tolerance.
    const state: ("unusable" | "rejected" | "accepted")[] = [];
    for (let i = 0; i < n; i++) {
      const p = frame.image[i];
      const q = frame.world[i];
      if (!usable(p) || !usable(q) || p.x <= -0.02 || p.x >= 1.02 || p.y <= -0.02 || p.y >= 1.02) {
        this.clearJoint(i);
        this.observed.delete(i);
        this.pending.delete(i);
        state.push("unusable");
      } else {
        state.push(!this.temporalGuard || this.accepts(i, p, q, frame.t, aspect) ? "accepted" : "rejected");
      }
    }
    // Pass 2 — anatomical consistency across landmarks (this person's own bone lengths).
    const implausible = this.segments
      ? this.segments.check(frame.world, state.map((s) => s === "accepted"))
      : new Set<number>();
    for (let i = 0; i < n; i++) {
      const p = frame.image[i];
      const q = frame.world[i];
      if (state[i] === "unusable") {
        image.push({ x: p?.x ?? NaN, y: p?.y ?? NaN, z: p?.z ?? NaN, visibility: 0 });
        world.push({ x: q?.x ?? NaN, y: q?.y ?? NaN, z: q?.z ?? NaN, visibility: 0 });
      } else if (state[i] === "rejected" || implausible.has(i)) {
        // Never feed a rejected point into the clinical tracker as observed.
        image.push({ ...p!, visibility: 0 });
        world.push({ ...q!, visibility: 0 });
      } else {
        image.push(this.smoothPoint("i", i, p!, frame.t));
        world.push(this.smoothPoint("w", i, q!, frame.t));
      }
    }
    return { t: frame.t, aspect: frame.aspect, image, world };
  }

  reset(): void {
    this.filters.clear();
    this.observed.clear();
    this.pending.clear();
    this.segments?.reset();
    this.lastT = null;
  }
}
