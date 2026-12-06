import { bodyTurn, hiddenLandmarks, nearSide, visibility } from "./geometry.ts";
import type { Side } from "./landmarks.ts";
import type {
  ExerciseDefinition,
  ExerciseOverrides,
  FaultRule,
  Position,
  HoldRule,
  LocalisedText,
  PoseFrame,
  RepRule,
} from "./types.ts";

export interface RepRecord {
  index: number;
  side: Side | null;
  startMs: number;
  endMs: number;
  /** Extreme metric value reached during the rep (the range of motion for this rep). */
  peak: number;
  /** Fraction of target range reached (can exceed 1). */
  progress: number;
  full: boolean;
  /** How long the end position was held, ms. */
  heldMs: number;
  faults: string[];
  quality: number;
  secondary: Record<string, number>;
}

export interface HoldRecord {
  side: Side | null;
  /** When the hold started and ended (same clock as the frames, ms). */
  startMs: number;
  endMs: number;
  seconds: number;
  completed: boolean;
  best: number;
  faults: string[];
  quality: number;
  secondary: Record<string, number>;
}

export type TrackerEvent =
  | { type: "rep"; rep: RepRecord }
  | { type: "partial"; rep: RepRecord; cue: LocalisedText }
  | { type: "fault"; side: Side | null; fault: FaultRule }
  | { type: "hold-complete"; hold: HoldRecord }
  | { type: "visibility"; ok: boolean; missing: number[] }
  /** The person is turned the wrong way for this exercise (e.g. facing the camera for a side-on exercise). */
  | { type: "view"; ok: boolean; want: "front" | "side" }
  | { type: "baseline-ready" }
  /** The start reading was thrown away (the person moved, or wasn't in the start position); it is being taken again. */
  | { type: "baseline-retry" }
  /** The person came into the box in the starting position (ok) or left it (counting pauses). */
  | { type: "placement"; ok: boolean }
  /** A hold ended before its target (e.g. the lifted foot touched down): the timer starts again. */
  | { type: "hold-broken"; seconds: number };

export type TrackerStatus = "placing" | "calibrating" | "not-visible" | "wrong-view" | "ready" | "active" | "holding";

export interface TrackerSnapshot {
  status: TrackerStatus;
  /** Current metric value per tracked side. */
  values: Partial<Record<Side, number | null>>;
  /** Current progress toward target (0..1) of the most advanced side. */
  progress: number;
  reps: { total: number; full: number; partial: number; left: number; right: number; fullLeft: number; fullRight: number };
  /** The person is inside the box in the starting position (always true without the placement option). */
  placed: boolean;
  holdSeconds: number;
  holdTarget: number;
  holdsCompleted: number;
  activeFaults: FaultRule[];
  visibility: number;
  /** Required landmarks currently off-screen or undetected (for "I can't see your knees"). */
  missing: number[];
  /** Body turn from facing the camera, 0..90 degrees (null if unknown). */
  turn: number | null;
  best: Partial<Record<Side, number>>;
  calibrationProgress: number;
}

export interface SessionResult {
  exerciseId: string;
  startedAt: number;
  endedAt: number;
  sides: Side[];
  reps: RepRecord[];
  holds: HoldRecord[];
  /** Best range of motion per side (metric units). */
  best: Partial<Record<Side, number>>;
  /** Mean peak across full + partial reps per side. */
  mean: Partial<Record<Side, number>>;
  quality: number;
  faultCounts: Record<string, number>;
  visibleRatio: number;
  activeSeconds: number;
  secondaryBest: Record<string, number>;
  thresholds: { reps?: RepRule; hold?: HoldRule };
}

export interface TrackerOptions {
  /** Side for unilateral exercises. Defaults to the side closest to the camera. */
  side?: Side;
  overrides?: ExerciseOverrides;
  /** Duration of neutral-baseline capture. */
  baselineMs?: number;
  /** Minimum mean landmark visibility to track. */
  minVisibility?: number;
  /**
   * Only count once the whole body is inside the on-screen box, in the exercise's starting
   * position (standing, lying...), for a moment. Leaving the box pauses counting.
   */
  placement?: boolean;
  /**
   * What must be inside the box: "full" (head to feet; seated: head to knees) or "upper" (head to
   * hips, for upper-body exercises, so the phone can stand closer). Defaults to "full".
   */
  framing?: Framing;
}

/** How much of the body the camera must see. */
export type Framing = "full" | "upper";

/** Head to hips is enough when an upright exercise never checks the knees, ankles or feet. */
export function framingFor(def: ExerciseDefinition): Framing {
  if (def.position !== "standing" && def.position !== "seated") return "full";
  const joints = [...def.required("left"), ...def.required("right")];
  return joints.every((i) => i <= 24) ? "upper" : "full";
}

/** The on-screen box the whole body must be inside, in camera-image coordinates (0..1). */
export interface PlacementBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** Upright exercises use a tall box; floor exercises a wide, low one. */
export function boxFor(position: Position): PlacementBox {
  return position === "standing" || position === "seated"
    ? { x0: 0.06, y0: 0.02, x1: 0.94, y1: 0.98 }
    : { x0: 0.02, y0: 0.12, x1: 0.98, y1: 0.98 };
}

/** The body points that must be inside the box: head to feet (seated: head to knees). */
const BOX_POINTS: Record<Position, number[]> = {
  standing: [0, 11, 12, 23, 24, 25, 26, 27, 28],
  seated: [0, 11, 12, 23, 24, 25, 26],
  supine: [0, 11, 12, 23, 24, 25, 26, 27, 28],
  prone: [0, 11, 12, 23, 24, 25, 26, 27, 28],
  quadruped: [0, 11, 12, 23, 24, 25, 26, 27, 28],
};

/** How long the person must be in place before counting starts, and out of it before it pauses. */
const PLACE_IN_MS = 1000;
const PLACE_OUT_MS = 600;

/** Head, shoulders and hips: the box points for upper-body exercises. */
const UPPER_POINTS = [0, 11, 12, 23, 24];

/** Every box point inside the box (`slack` widens it, so small wobbles at the edge don't pause counting). */
export function inBox(f: PoseFrame, position: Position, slack = 0, framing: Framing = "full"): boolean {
  const b = boxFor(position);
  return (framing === "upper" ? UPPER_POINTS : BOX_POINTS[position]).every((i) => {
    const p = f.image[i];
    // Placement is positional only. Whether a joint is reliable enough to MEASURE is decided by the
    // visibility gate (with its grace period); repeating a visibility test here made setup and
    // in-set placement fail on flickery ankles/wrists that never feed a measurement.
    return !!p && Number.isFinite(p.x) && Number.isFinite(p.y) &&
      p.x >= b.x0 - slack && p.x <= b.x1 + slack && p.y >= b.y0 - slack && p.y <= b.y1 + slack;
  });
}

/** Once in place, the box may be overstepped by this much before counting pauses. */
const BOX_SLACK = 0.05;

/**
 * In the exercise's starting position: upright (trunk within 50 degrees of vertical) for
 * standing and seated exercises, lying or on all fours (trunk more than 50 degrees from vertical)
 * for floor exercises. Stops walking to the mat from counting as reps.
 */
export function inStartPosition(f: PoseFrame, position: Position): boolean {
  const sh = { x: ((f.image[11]?.x ?? 0) + (f.image[12]?.x ?? 0)) / 2, y: ((f.image[11]?.y ?? 0) + (f.image[12]?.y ?? 0)) / 2 };
  const hp = { x: ((f.image[23]?.x ?? 0) + (f.image[24]?.x ?? 0)) / 2, y: ((f.image[23]?.y ?? 0) + (f.image[24]?.y ?? 0)) / 2 };
  const dx = Math.abs(sh.x - hp.x) * (f.aspect || 1);
  const dy = Math.abs(sh.y - hp.y);
  const fromVertical = (Math.atan2(dx, dy) * 180) / Math.PI;
  return position === "standing" || position === "seated" ? fromVertical < 50 : fromVertical > 50;
}

/** Side-on exercises need the body turned at least this far from facing the camera (degrees). */
const SIDE_MIN_TURN = 35;
/** Facing exercises allow at most this much turn. */
const FRONT_MAX_TURN = 55;
/** How long the wrong orientation must persist before tracking pauses (avoids flicker). */
const VIEW_DEBOUNCE_MS = 700;
/**
 * During a rep the wrong orientation must persist this long. The turn estimate comes from MediaPipe's
 * depth of the hips, and the movement itself can swing it: on a real seated knee-extension video every
 * leg extension dropped the estimated turn from ~38 to ~22 deg (no body rotation; median turn 25 / 50 /
 * 31 deg on the full / lite / heavy model for the same video), pausing tracking mid-rep at the top.
 * A real turn away from the camera still pauses tracking, after the rep.
 */
const VIEW_DEBOUNCE_ACTIVE_MS = 3000;

export const PARTIAL_CUE: LocalisedText = {
  en: "Good. Try to go a little further next time.",
  hi: "अच्छा। अगली बार थोड़ा और आगे तक जाइए।",
};
export const HOLD_CUE: LocalisedText = {
  en: "Hold the end position a little longer.",
  hi: "आख़िरी स्थिति में थोड़ा और रुकिए।",
};

/**
 * Persistence gate: a fault must be seen on this many frames in a row, for at least this long,
 * before it is treated as real (one or two jittery frames are not a fault).
 */
const FAULT_MIN_FRAMES = 8;
const FAULT_DEBOUNCE_MS = 400;
/**
 * A rep is judged once, at its end: a fault fails the rep only if it was there at the top of the
 * movement (within this much progress of the peak), or for this share of the rep.
 */
const PEAK_WINDOW = 0.08;
const FAULT_REP_SHARE = 0.4;
/** RepRule.restAdapt: a resting position = the metric stays within REST_STEADY units for REST_STEADY_MS. */
const REST_STEADY_MS = 1000;
const REST_STEADY = 8;
/** Gap kept between the (shifted) start and return thresholds, progress units. */
const REST_HYSTERESIS = 0.1;
/** RepRule.restAdapt: going back down by this much (progress) after a top near rest ends the rep there. */
const REST_REVERSAL = 0.2;
/** Joints may drop out for this long (and this many frames) before tracking says it can't see them. */
const HIDDEN_GRACE_MS = 350;
const HIDDEN_GRACE_FRAMES = 8;
const FAULT_CUE_INTERVAL_MS = 3500;
const HOLD_DROPOUT_MS = 400;

interface FaultState {
  since: number | null;
  /** Frames in a row the fault has been seen. */
  frames: number;
  active: boolean;
  lastCue: number;
}

interface SecondaryAcc {
  value: number;
  n: number;
  sum: number;
  sumSq: number;
}

class SideMachine {
  phase: "rest" | "active" = "rest";
  startT = 0;
  peakP = -Infinity;
  peakV = NaN;
  atPeakSince: number | null = null;
  heldMs = 0;
  faultsInRep = new Set<string>();
  faults = new Map<string, FaultState>();
  /** Per rep: how long each fault was active, and which were active at the top of the movement. */
  faultMs = new Map<string, number>();
  peakFaults = new Set<string>();
  secondary = new Map<string, SecondaryAcc>();
  value: number | null = null;
  progress = 0;
  /** Recent resting values of relative fault measures (see FaultRule.measure). */
  restMeasures = new Map<string, number[]>();
  // hold
  holdStart: number | null = null;
  lastInZone = 0;
  holdAccMs = 0;
  holdBest = NaN;
  holdDoneThisSegment = false;
  best = NaN;
  /** Learned resting progress (RepRule.restAdapt): 0 = rests at the definition's `rest`. */
  restP = 0;
  /** Recent progress samples, for detecting a steady resting position. */
  recentP: { t: number; p: number }[] = [];
  /** Lowest progress since the bottom of the current rep, and when (turning-point detection). */
  troughP = Infinity;
  troughT = 0;
  readonly side: Side;

  constructor(side: Side) {
    this.side = side;
  }

  resetRep(): void {
    this.peakP = -Infinity;
    this.peakV = NaN;
    this.atPeakSince = null;
    this.heldMs = 0;
    this.faultsInRep.clear();
    this.faultMs.clear();
    this.peakFaults.clear();
    this.secondary.clear();
    this.troughP = Infinity;
    this.troughT = 0;
  }

  /** Faults active right now (past the persistence gate). */
  activeFaultIds(): string[] {
    const ids: string[] = [];
    for (const [id, st] of this.faults) if (st.active) ids.push(id);
    return ids;
  }
}

/**
 * A start reading is steady when most samples sit close to the middle value: a few jittery
 * frames are fine, a person still moving is not.
 */
function steadyStart(samples: number[], mid: number, unit: string): boolean {
  const tolerance = unit === "deg" ? 8 : unit === "cm" ? 3 : Infinity;
  const close = samples.filter((v) => Math.abs(v - mid) <= tolerance).length;
  return close >= 0.8 * samples.length;
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? (s[m] as number) : ((s[m - 1] as number) + (s[m] as number)) / 2;
}

function qualityOf(faultIds: Iterable<string>, rules: FaultRule[], full: boolean): number {
  let q = full ? 100 : 75;
  for (const id of faultIds) {
    const r = rules.find((x) => x.id === id);
    q -= r?.severity === "major" ? 25 : 10;
  }
  return Math.max(0, Math.min(100, q));
}

/**
 * Real-time tracker for one exercise. Feed it smoothed PoseFrames; it returns events
 * (reps, faults, holds) and exposes a snapshot for UI rendering.
 */
export class ExerciseTracker {
  readonly def: ExerciseDefinition;
  readonly repRule: Required<RepRule> | null;
  readonly holdRule: HoldRule | null;
  private readonly opts: Required<Pick<TrackerOptions, "baselineMs" | "minVisibility">> & TrackerOptions;
  private machines: SideMachine[] = [];
  private lockedSide: Side | null;
  private baseline = new Map<Side, number>();
  private baselineSamples = new Map<Side, number[]>();
  private baselineStart: number | null = null;
  private baselineDone: boolean;
  private reps: RepRecord[] = [];
  private holds: HoldRecord[] = [];
  private faultCounts: Record<string, number> = {};
  private firstT: number | null = null;
  private lastT = 0;
  private frames = 0;
  private visibleFrames = 0;
  private activeMs = 0;
  private wasVisible = true;
  private lastVisibility = 0;
  private status: TrackerStatus = "ready";
  private missing: number[] = [];
  private turn: number | null = null;
  private wrongView = false;
  private wrongViewSince: number | null = null;
  private rightViewSince: number | null = null;
  private placed: boolean;
  private placeSince: number | null = null;
  private outSince: number | null = null;
  private hiddenSince: number | null = null;
  private hiddenFrames = 0;
  private lastUsableT: number | null = null;
  private interrupted = false;

  constructor(def: ExerciseDefinition, options: TrackerOptions = {}) {
    this.def = def;
    this.opts = { baselineMs: 1500, minVisibility: 0.5, ...options };
    this.repRule = def.reps
      ? {
          enter: 0.35,
          exit: 0.15,
          full: 0.85,
          partial: 0.5,
          minRepMs: 500,
          holdMs: 0,
          restAdapt: 0,
          ...def.reps,
          ...options.overrides?.reps,
        }
      : null;
    this.holdRule = def.hold ? { ...def.hold, ...options.overrides?.hold } : null;
    this.lockedSide = options.side ?? null;
    this.placed = !options.placement;
    this.baselineDone = !def.metric.baselineOf;
    if (def.laterality === "alternating") {
      this.machines = [new SideMachine("left"), new SideMachine("right")];
    }
  }

  /**
   * Unilateral exercises measure one side. Until the first rep or hold starts, the side follows
   * the near side every frame (nothing measured is lost: no rep is under way); it is locked when
   * the first rep or hold begins, i.e. when the person is in the exercise position.
   * Locking on the very first frame picked the side from whatever the camera saw first, usually
   * a close-up while the phone is set down; locking at the first measured frame still caught the
   * person facing the camera before turning side-on. On a real side-view recording both locked
   * the far, hidden arm for the whole session (0-1 of 7 reps counted).
   */
  private ensureMachines(f: PoseFrame): void {
    if (this.machines.length && (this.lockedSide !== null || this.def.laterality !== "unilateral")) return;
    const side = this.lockedSide ?? nearSide(f);
    if (this.machines[0]?.side !== side) this.machines = [new SideMachine(side)];
  }

  /** For bilateral exercises viewed from the side, follow the near side each frame. */
  private sideFor(m: SideMachine, f: PoseFrame): Side {
    if (this.def.laterality === "bilateral" && !this.opts.side) return nearSide(f);
    return m.side;
  }

  /** Do not bridge an unobserved movement, hold or calibration interval. */
  private interruptMeasurement(): void {
    this.interrupted = true;
    for (const m of this.machines) {
      m.atPeakSince = null;
      m.value = null;
      m.faults.clear();
    }
    if (!this.baselineDone) {
      this.baselineStart = null;
      this.baselineSamples.clear();
    }
  }

  /**
   * After an unobserved interval, drop the rep or hold that was under way only if the interval
   * was long enough to hide a whole one. A rep can't complete faster than `minRepMs`, so a
   * shorter gap (a few missed detections at 12-30 fps) cannot hide a rep and must not erase the
   * one being tracked; holds keep their own `HOLD_DROPOUT_MS` rule.
   */
  private unobservedLimitMs(): number {
    return this.repRule ? Math.max(this.repRule.minRepMs, HOLD_DROPOUT_MS) : HOLD_DROPOUT_MS;
  }

  private recoverMeasurement(t: number): void {
    if (this.lastUsableT !== null && (t <= this.lastUsableT || t - this.lastUsableT > this.unobservedLimitMs())) {
      this.interruptMeasurement();
      for (const m of this.machines) {
        m.phase = "rest";
        m.resetRep();
        m.holdStart = null;
        m.holdAccMs = 0;
        m.holdDoneThisSegment = false;
        m.restMeasures.clear();
        m.progress = 0;
      }
    }
  }

  update(f: PoseFrame): TrackerEvent[] {
    const events: TrackerEvent[] = [];
    if (this.firstT === null) this.firstT = f.t;
    let dt = this.frames > 0 ? Math.max(0, Math.min(f.t - this.lastT, 200)) : 0;
    this.recoverMeasurement(f.t);
    this.lastT = f.t;
    this.frames++;
    this.ensureMachines(f);

    // Placement gate: whole body in the box, in the starting position.
    if (this.opts.placement && !this.stepPlacement(f, events)) {
      this.interruptMeasurement();
      this.status = "placing";
      return events;
    }

    // Visibility gate.
    const req = new Set<number>();
    for (const m of this.machines) for (const i of this.def.required(this.sideFor(m, f))) req.add(i);
    const vis = visibility(f, [...req]);
    this.lastVisibility = vis;
    // Every required joint must be on screen: a joint MediaPipe has to guess gives false angles.
    this.missing = hiddenLandmarks(f, [...req]);
    const seenNow = vis >= this.opts.minVisibility && this.missing.length === 0;
    // Persistence gate: a joint that drops out for a few frames doesn't stop tracking or trigger
    // "I can't see your ..."; those frames are skipped quietly. Skipped frames are never measured
    // and add no hold/active time (dt is zeroed on the next seen frame), but the calibration,
    // rep and peak state carry on: clearing them on every flicker made calibration and reps
    // restart endlessly on real cameras.
    let visible = seenNow;
    if (seenNow) {
      this.hiddenSince = null;
      this.hiddenFrames = 0;
    } else if (this.wasVisible) {
      this.hiddenSince ??= f.t;
      this.hiddenFrames++;
      if (f.t - this.hiddenSince < HIDDEN_GRACE_MS || this.hiddenFrames < HIDDEN_GRACE_FRAMES) {
        this.interrupted = true;
        // Not measured now; a peak dwell must be observed, so it restarts.
        for (const m of this.machines) { m.value = null; m.atPeakSince = null; }
        return events;
      }
    }
    if (visible !== this.wasVisible) {
      events.push({ type: "visibility", ok: visible, missing: this.missing });
      this.wasVisible = visible;
    }
    if (!visible) {
      this.interruptMeasurement();
      this.status = "not-visible";
      return events;
    }
    this.visibleFrames++;

    // Orientation gate: a side-on exercise measured from the front (or vice versa) gives nonsense numbers.
    this.turn = bodyTurn(f);
    if (this.turn !== null) {
      const wrong = this.def.view === "side" ? this.turn < SIDE_MIN_TURN : this.turn > FRONT_MAX_TURN;
      if (wrong) {
        this.rightViewSince = null;
        if (this.wrongViewSince === null) this.wrongViewSince = f.t;
      } else {
        this.wrongViewSince = null;
        if (this.rightViewSince === null) this.rightViewSince = f.t;
      }
      const midRep = this.machines.some((m) => m.phase === "active");
      const debounce = midRep ? VIEW_DEBOUNCE_ACTIVE_MS : VIEW_DEBOUNCE_MS;
      if (!this.wrongView && this.wrongViewSince !== null && f.t - this.wrongViewSince >= debounce) {
        this.wrongView = true;
        events.push({ type: "view", ok: false, want: this.def.view });
      } else if (this.wrongView && this.rightViewSince !== null && f.t - this.rightViewSince >= VIEW_DEBOUNCE_MS / 2) {
        this.wrongView = false;
        events.push({ type: "view", ok: true, want: this.def.view });
      }
    }
    if (this.wrongView) {
      this.interruptMeasurement();
      this.status = "wrong-view";
      return events;
    }

    if (this.interrupted) {
      dt = 0;
      for (const m of this.machines) if (m.holdStart !== null) m.lastInZone = f.t;
    }
    this.interrupted = false;
    this.lastUsableT = f.t;

    // Neutral baseline capture.
    if (!this.baselineDone) {
      this.status = "calibrating";
      if (this.baselineStart === null) this.baselineStart = f.t;
      for (const m of this.machines) {
        const s = this.sideFor(m, f);
        const v = this.def.metric.baselineOf?.(f, s);
        if (v !== null && v !== undefined && Number.isFinite(v)) {
          const arr = this.baselineSamples.get(m.side) ?? [];
          arr.push(v);
          this.baselineSamples.set(m.side, arr);
        }
      }
      if (f.t - this.baselineStart >= this.opts.baselineMs) {
        const taken = new Map<Side, number>();
        let usable = true;
        for (const m of this.machines) {
          const arr = this.baselineSamples.get(m.side);
          if (!arr || !arr.length) continue;
          const mid = median(arr);
          if (!steadyStart(arr, mid, this.def.metric.unit) || Math.abs(mid) > (this.def.metric.baselineLimit ?? Infinity)) usable = false;
          taken.set(m.side, mid);
        }
        if (!usable) {
          // Moving, or not in the start position (e.g. still looking aside): take it again.
          this.baselineStart = f.t;
          this.baselineSamples.clear();
          events.push({ type: "baseline-retry" });
          return events;
        }
        for (const [s, v] of taken) this.baseline.set(s, v);
        this.baselineDone = true;
        events.push({ type: "baseline-ready" });
      }
      return events;
    }

    let anyActive = false;
    let anyHolding = false;
    for (const m of this.machines) {
      const side = this.sideFor(m, f);
      const v = this.def.metric.compute(f, side, { baseline: this.baseline.get(m.side) ?? null });
      m.value = v !== null && Number.isFinite(v) ? v : null;
      if (m.value === null) continue;

      this.updateSecondary(m, f, side);
      this.evaluateFaults(m, f, side, dt, events);

      if (this.repRule) {
        this.stepReps(m, f.t, events);
        if (m.phase === "active") anyActive = true;
      }
      if (this.holdRule) {
        if (this.stepHold(m, f.t, events)) anyHolding = true;
      }
    }
    if (anyActive || anyHolding) this.activeMs += dt;
    if ((anyActive || anyHolding) && this.def.laterality === "unilateral") this.lockedSide ??= this.machines[0]!.side;
    this.status = anyHolding ? "holding" : anyActive ? "active" : "ready";
    return events;
  }

  /** Returns whether the person is in place (counting allowed). */
  private stepPlacement(f: PoseFrame, events: TrackerEvent[]): boolean {
    const pos = this.def.position;
    if (!this.placed) {
      if (inBox(f, pos, 0, this.opts.framing) && inStartPosition(f, pos)) {
        this.placeSince ??= f.t;
        if (f.t - this.placeSince >= PLACE_IN_MS) {
          this.placed = true;
          this.outSince = null;
          events.push({ type: "placement", ok: true });
        }
      } else this.placeSince = null;
      return this.placed;
    }
    if (inBox(f, pos, BOX_SLACK, this.opts.framing)) {
      this.outSince = null;
      return true;
    }
    this.outSince ??= f.t;
    if (f.t - this.outSince < PLACE_OUT_MS) return true;
    // Out of the box: pause, and drop the rep or hold that was under way.
    this.placed = false;
    this.placeSince = null;
    for (const m of this.machines) {
      m.phase = "rest";
      m.resetRep();
      if (m.holdStart !== null) {
        if (!m.holdDoneThisSegment && m.holdAccMs >= 1000) {
          this.closeHold(m, false);
          events.push({ type: "hold-broken", seconds: Math.round(m.holdAccMs / 100) / 10 });
        }
        m.holdStart = null;
        m.holdAccMs = 0;
      }
    }
    events.push({ type: "placement", ok: false });
    return false;
  }

  private updateSecondary(m: SideMachine, f: PoseFrame, side: Side): void {
    const active = m.phase === "active" || m.holdStart !== null;
    if (!active || !this.def.secondary) return;
    for (const s of this.def.secondary) {
      const v = s.compute(f, side);
      if (v === null || !Number.isFinite(v)) continue;
      const acc = m.secondary.get(s.id) ?? { value: NaN, n: 0, sum: 0, sumSq: 0 };
      acc.n++;
      acc.sum += v;
      acc.sumSq += v * v;
      if (s.keep === "min") acc.value = Number.isNaN(acc.value) ? v : Math.min(acc.value, v);
      else if (s.keep === "max") acc.value = Number.isNaN(acc.value) ? v : Math.max(acc.value, v);
      else {
        const mean = acc.sum / acc.n;
        acc.value = Math.sqrt(Math.max(0, acc.sumSq / acc.n - mean * mean));
      }
      m.secondary.set(s.id, acc);
    }
  }

  private evaluateFaults(m: SideMachine, f: PoseFrame, side: Side, dt: number, events: TrackerEvent[]): void {
    const moving = m.phase === "active" || m.holdStart !== null;
    for (const rule of this.def.faults) {
      const st = m.faults.get(rule.id) ?? { since: null, frames: 0, active: false, lastCue: -Infinity };
      const applies = rule.phase === "any" || moving;
      let hit = false;
      const seen = !rule.uses || hiddenLandmarks(f, rule.uses(side), 0.5).length === 0;
      if (rule.measure && seen) {
        let v: number | null = null;
        try {
          v = rule.measure(f, side);
        } catch {
          v = null;
        }
        if (v !== null && Number.isFinite(v)) {
          const rest = m.restMeasures.get(rule.id) ?? [];
          if (!moving) {
            rest.push(v);
            if (rest.length > 15) rest.shift();
            m.restMeasures.set(rule.id, rest);
          } else if (applies && rest.length >= 5) {
            hit = v - median(rest) > (rule.rise ?? 0);
          }
        }
      } else if (applies && seen) {
        try {
          hit = rule.test(f, side);
        } catch {
          hit = false;
        }
      }
      if (hit) {
        if (st.since === null) st.since = f.t;
        st.frames++;
        if (!st.active && f.t - st.since >= FAULT_DEBOUNCE_MS && st.frames >= FAULT_MIN_FRAMES) {
          st.active = true;
          this.faultCounts[rule.id] = (this.faultCounts[rule.id] ?? 0) + 1;
        }
        if (st.active) {
          m.faultsInRep.add(rule.id);
          if (m.phase === "active") m.faultMs.set(rule.id, (m.faultMs.get(rule.id) ?? 0) + dt);
          if (f.t - st.lastCue >= FAULT_CUE_INTERVAL_MS) {
            st.lastCue = f.t;
            events.push({ type: "fault", side: this.def.laterality === "bilateral" ? null : m.side, fault: rule });
          }
        }
      } else {
        st.since = null;
        st.frames = 0;
        st.active = false;
      }
      m.faults.set(rule.id, st);
    }
  }

  private progressOf(v: number): number {
    const r = this.repRule ?? { rest: 0, target: this.holdRule?.threshold ?? 1 };
    const span = r.target - r.rest;
    if (span === 0) return 0;
    return (v - r.rest) / span;
  }

  /**
   * RepRule.restAdapt. Some metrics never read their nominal resting value for some people or pose
   * models: on real front-view squat videos a visibly straight standing knee read 142-157 deg in 3D
   * (rest 168), so the rep never "returned" and later reps were not counted at all. When the metric
   * holds still near the top (1 s within 8 units, no further than restAdapt from `rest`), that value
   * becomes the person's resting value for the start/return thresholds. A steadier, more extended
   * rest moves it back. Depth targets are untouched.
   */
  private learnRest(m: SideMachine, t: number, p: number): void {
    const r = this.repRule!;
    const span = Math.abs(r.target - r.rest);
    if (!r.restAdapt || span === 0) return;
    const buf = m.recentP;
    buf.push({ t, p });
    while (buf.length && buf[0]!.t < t - REST_STEADY_MS) buf.shift();
    if (t - buf[0]!.t < REST_STEADY_MS * 0.9) return;
    let lo = Infinity, hi = -Infinity, sum = 0;
    for (const x of buf) { lo = Math.min(lo, x.p); hi = Math.max(hi, x.p); sum += x.p; }
    const maxP = r.restAdapt / span;
    if ((hi - lo) * span > REST_STEADY || hi > r.exit + maxP) return;
    m.restP = Math.max(0, Math.min(maxP, sum / buf.length));
  }

  private stepReps(m: SideMachine, t: number, events: TrackerEvent[]): void {
    const r = this.repRule!;
    const v = m.value!;
    const p = this.progressOf(v);
    m.progress = p;
    this.learnRest(m, t, p);
    const exitP = r.exit + m.restP;
    const enterP = Math.max(r.enter, exitP + REST_HYSTERESIS);
    if (m.phase === "rest") {
      if (p >= enterP) {
        m.phase = "active";
        m.startT = t;
        m.resetRep();
      }
    }
    if (m.phase === "active") {
      if (p > m.peakP) {
        // A new top of the movement: the faults that matter are the ones present up here.
        if (p > m.peakP + PEAK_WINDOW) m.peakFaults.clear();
        m.peakP = p;
        m.peakV = v;
      }
      if (p >= m.peakP - PEAK_WINDOW) for (const id of m.activeFaultIds()) m.peakFaults.add(id);
      if (p >= r.full) {
        if (m.atPeakSince === null) m.atPeakSince = t;
        m.heldMs = Math.max(m.heldMs, t - m.atPeakSince);
      } else {
        m.atPeakSince = null;
      }
      if (r.restAdapt && m.peakP >= r.partial) {
        // Continuous reps without a pause at the top: the person came back up to a top within the
        // restAdapt band and is going down again, so that top ended the rep and starts the next.
        const maxP = r.restAdapt / Math.abs(r.target - r.rest);
        if (p < m.troughP) { m.troughP = p; m.troughT = t; }
        if (m.troughP <= r.exit + maxP && p >= m.troughP + REST_REVERSAL) {
          const top = m.troughT;
          this.closeRep(m, top, events);
          m.phase = "active";
          m.startT = top;
          m.peakP = p;
          m.peakV = v;
          return;
        }
      }
      if (p <= exitP) {
        this.closeRep(m, t, events);
        m.phase = "rest";
      }
    }
  }

  /** Ends the current rep at `t`: records it (full / partial) if it was long and deep enough. */
  private closeRep(m: SideMachine, t: number, events: TrackerEvent[]): void {
    const r = this.repRule!;
    const dur = t - m.startT;
    if (dur >= r.minRepMs && m.peakP >= r.partial) {
      const reachedFull = m.peakP >= r.full;
      const heldEnough = m.heldMs >= r.holdMs;
      // Judged once per rep: a fault at the top of the movement, or for a large share of the rep,
      // means the rep is not counted ("not complete", do it again). Brief wobbles on the way don't.
      const repFaults = new Set<string>();
      for (const id of m.faultsInRep) {
        if (m.peakFaults.has(id) || (m.faultMs.get(id) ?? 0) >= FAULT_REP_SHARE * dur) repFaults.add(id);
      }
      const faulty = repFaults.size > 0;
      const full = reachedFull && heldEnough && !faulty;
      const secondary: Record<string, number> = {};
      for (const [k, acc] of m.secondary) if (Number.isFinite(acc.value)) secondary[k] = acc.value;
      const rep: RepRecord = {
        index: this.reps.length + 1,
        side: this.def.laterality === "bilateral" ? null : m.side,
        startMs: m.startT,
        endMs: t,
        peak: m.peakV,
        progress: m.peakP,
        full,
        heldMs: m.heldMs,
        faults: [...repFaults],
        quality: qualityOf(repFaults, this.def.faults, full),
        secondary,
      };
      this.reps.push(rep);
      if (this.isBetter(m.peakV, m.best)) m.best = m.peakV;
      if (full) events.push({ type: "rep", rep });
      else events.push({ type: "partial", rep, cue: reachedFull && !faulty ? HOLD_CUE : PARTIAL_CUE });
    }
    m.resetRep();
  }

  /** Larger progress = better, regardless of whether the metric rises or falls. */
  private isBetter(v: number, current: number): boolean {
    if (Number.isNaN(current)) return true;
    return this.progressOf(v) > this.progressOf(current);
  }

  /** Returns true while the side is in the hold zone. */
  private stepHold(m: SideMachine, t: number, events: TrackerEvent[]): boolean {
    const h = this.holdRule!;
    const v = m.value!;
    const inZone = h.comparator === "gte" ? v >= h.threshold : v <= h.threshold;
    m.progress = Math.max(0, Math.min(1, m.holdStart === null ? 0 : m.holdAccMs / (h.targetSeconds * 1000)));

    if (inZone) {
      if (m.holdStart === null) {
        m.holdStart = t;
        m.holdAccMs = 0;
        m.holdBest = v;
        m.holdDoneThisSegment = false;
        m.faultsInRep.clear();
        m.secondary.clear();
      } else {
        m.holdAccMs += Math.min(t - m.lastInZone, 200);
      }
      m.lastInZone = t;
      if (h.comparator === "gte" ? v > m.holdBest : v < m.holdBest) m.holdBest = v;
      if (!m.holdDoneThisSegment && m.holdAccMs >= h.targetSeconds * 1000) {
        m.holdDoneThisSegment = true;
        events.push({ type: "hold-complete", hold: this.closeHold(m, true) });
      }
      return true;
    }

    if (m.holdStart !== null && t - m.lastInZone > HOLD_DROPOUT_MS) {
      if (!m.holdDoneThisSegment && m.holdAccMs >= 1000) {
        this.closeHold(m, false);
        events.push({ type: "hold-broken", seconds: Math.round(m.holdAccMs / 100) / 10 });
      }
      m.holdStart = null;
      m.holdAccMs = 0;
    }
    return m.holdStart !== null;
  }

  private closeHold(m: SideMachine, completed: boolean): HoldRecord {
    const secondary: Record<string, number> = {};
    for (const [k, acc] of m.secondary) if (Number.isFinite(acc.value)) secondary[k] = acc.value;
    const rec: HoldRecord = {
      side: this.def.laterality === "bilateral" ? null : m.side,
      startMs: m.holdStart ?? this.lastT,
      endMs: this.lastT,
      seconds: Math.round(m.holdAccMs / 100) / 10,
      completed,
      best: m.holdBest,
      faults: [...m.faultsInRep],
      quality: qualityOf(m.faultsInRep, this.def.faults, completed),
      secondary,
    };
    this.holds.push(rec);
    if (Number.isNaN(m.best) || (this.holdRule!.comparator === "gte" ? m.holdBest > m.best : m.holdBest < m.best)) {
      m.best = m.holdBest;
    }
    return rec;
  }

  snapshot(): TrackerSnapshot {
    const values: Partial<Record<Side, number | null>> = {};
    const best: Partial<Record<Side, number>> = {};
    let progress = 0;
    let holdSeconds = 0;
    const active = new Map<string, FaultRule>();
    for (const m of this.machines) {
      values[m.side] = m.value;
      if (Number.isFinite(m.best)) best[m.side] = m.best;
      progress = Math.max(progress, m.progress);
      holdSeconds = Math.max(holdSeconds, m.holdAccMs / 1000);
      for (const [id, st] of m.faults) {
        if (st.active) {
          const r = this.def.faults.find((x) => x.id === id);
          if (r) active.set(id, r);
        }
      }
    }
    const full = this.reps.filter((r) => r.full).length;
    const calibrationProgress =
      this.baselineDone || this.baselineStart === null
        ? this.baselineDone
          ? 1
          : 0
        : Math.min(1, (this.lastT - this.baselineStart) / this.opts.baselineMs);
    return {
      status: this.status,
      values,
      progress: Math.max(0, Math.min(1, progress)),
      reps: {
        total: this.reps.length,
        full,
        partial: this.reps.length - full,
        left: this.reps.filter((r) => r.side === "left").length,
        right: this.reps.filter((r) => r.side === "right").length,
        fullLeft: this.reps.filter((r) => r.full && r.side === "left").length,
        fullRight: this.reps.filter((r) => r.full && r.side === "right").length,
      },
      placed: this.placed,
      holdSeconds,
      holdTarget: this.holdRule?.targetSeconds ?? 0,
      holdsCompleted: this.holds.filter((h) => h.completed).length,
      activeFaults: [...active.values()],
      visibility: this.lastVisibility,
      missing: this.missing,
      turn: this.turn,
      best,
      calibrationProgress,
    };
  }

  /** Reps and holds recorded so far (read-only, does not close open holds). */
  history(): { reps: readonly RepRecord[]; holds: readonly HoldRecord[] } {
    return { reps: this.reps.slice(), holds: this.holds.slice() };
  }

  /** Close any open hold and return the session result. */
  finish(): SessionResult {
    for (const m of this.machines) {
      if (this.holdRule && m.holdStart !== null && !m.holdDoneThisSegment && m.holdAccMs >= 1000) {
        this.closeHold(m, false);
        m.holdStart = null;
      }
    }
    const best: Partial<Record<Side, number>> = {};
    const mean: Partial<Record<Side, number>> = {};
    for (const m of this.machines) {
      if (Number.isFinite(m.best)) best[m.side] = m.best;
      const peaks = this.reps.filter((r) => (r.side ?? m.side) === m.side).map((r) => r.peak);
      if (peaks.length) mean[m.side] = peaks.reduce((a, b) => a + b, 0) / peaks.length;
    }
    const qs = [...this.reps.map((r) => r.quality), ...this.holds.map((h) => h.quality)];
    const quality = qs.length ? Math.round(qs.reduce((a, b) => a + b, 0) / qs.length) : 0;
    const secondaryBest: Record<string, number> = {};
    for (const s of this.def.secondary ?? []) {
      const vals = [...this.reps, ...this.holds].map((r) => r.secondary[s.id]).filter((x): x is number => x !== undefined);
      if (vals.length) secondaryBest[s.id] = s.keep === "min" ? Math.min(...vals) : s.keep === "max" ? Math.max(...vals) : Math.min(...vals);
    }
    return {
      exerciseId: this.def.id,
      startedAt: this.firstT ?? 0,
      endedAt: this.lastT,
      sides: this.machines.map((m) => m.side),
      reps: this.reps,
      holds: this.holds,
      best,
      mean,
      quality,
      faultCounts: { ...this.faultCounts },
      visibleRatio: this.frames ? this.visibleFrames / this.frames : 0,
      activeSeconds: Math.round(this.activeMs / 100) / 10,
      secondaryBest,
      thresholds: { reps: this.repRule ?? undefined, hold: this.holdRule ?? undefined },
    };
  }
}
