// Regression tests for tracking on real phone cameras: 12-16 fps, required joints that flicker
// below the visibility floor for single frames, and short runs of frames with no detection.
// (Timings mirror real recordings: 62 ms median frame interval, single-frame knee/ankle drops.)
import assert from "node:assert/strict";
import { test } from "node:test";
import { ExerciseTracker } from "../src/tracker.ts";
import { getExercise } from "../src/exercises/index.ts";
import { LM } from "../src/landmarks.ts";
import { makeFrame } from "./synthetic.ts";
import type { PoseParams } from "./synthetic.ts";

const DT = 62; // ~16 fps

function frame(t: number, o: PoseParams = {}, kneeVisible = true) {
  const f = makeFrame(t, o);
  if (!kneeVisible) f.image[LM.leftKnee]!.visibility = 0.1; // below the 0.2 per-joint floor: a real dropout
  return f;
}

/** Stand still for `ms`, every `every`-th frame with the left knee below the visibility floor. */
function stand(tr: ExerciseTracker, t0: number, ms: number, every: number, o: PoseParams = {}): number {
  let k = 0, t = t0;
  for (; t < t0 + ms; t += DT) tr.update(frame(t, { kneeFlex: 0, ...o }, ++k % every !== 0));
  return t;
}

/** One squat: down to 90 degrees over 1.2 s and back up, optionally skipping frames at the bottom. */
function squat(tr: ExerciseTracker, t0: number, gapMs = 0, flickerAtBottom = 0): number {
  let t = t0;
  for (let a = 0; a <= 90; a += 5, t += DT / 1.5) tr.update(frame(t, { kneeFlex: a }));
  for (let k = 0; k < flickerAtBottom; k++, t += DT) tr.update(frame(t, { kneeFlex: 90 }, false));
  t += gapMs; // no detections at all: no frames reach the tracker
  for (let a = 90; a >= 0; a -= 5, t += DT / 1.5) tr.update(frame(t, { kneeFlex: a }));
  return t;
}

test("calibration completes although a required joint drops for single frames", () => {
  // Calf raise calibrates a standing baseline (1.5 s) and needs the knee, side-on.
  const tr = new ExerciseTracker(getExercise("calf-raise")!);
  stand(tr, 0, 4000, 4, { turn: 90 }); // one dropped frame in four, for 4 s
  assert.notEqual(tr.snapshot().status, "calibrating");
});

test("a short detection gap at the bottom of a squat does not erase the rep", () => {
  const tr = new ExerciseTracker(getExercise("squat")!);
  const t = stand(tr, 0, 2500, 1000);
  squat(tr, t, 500); // 500 ms without detections: shorter than any real squat (minRepMs 900)
  assert.equal(tr.snapshot().reps.total, 1);
});

test("a few flickering frames at the bottom do not erase the rep", () => {
  const tr = new ExerciseTracker(getExercise("squat")!);
  const t = stand(tr, 0, 2500, 1000);
  squat(tr, t, 0, 3);
  assert.equal(tr.snapshot().reps.total, 1);
});

test("a gap long enough to hide a whole rep still drops the rep under way", () => {
  const tr = new ExerciseTracker(getExercise("squat")!);
  const t = stand(tr, 0, 2500, 1000);
  squat(tr, t, 1500);
  assert.equal(tr.snapshot().reps.total, 0);
});
