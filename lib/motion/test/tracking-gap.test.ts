import assert from "node:assert/strict";
import { test } from "node:test";
import { ExerciseTracker } from "../src/tracker.ts";
import { getExercise } from "../src/exercises/index.ts";
import { makeFrame } from "./synthetic.ts";

test("a long camera gap cannot complete an in-progress squat", () => {
  const tracker = new ExerciseTracker(getExercise("squat")!);
  for (let t = 0; t <= 900; t += 30) {
    tracker.update(makeFrame(t, { kneeFlex: Math.min(90, t / 10) }));
  }
  tracker.update(makeFrame(2000, { kneeFlex: 0 }));
  assert.equal(tracker.snapshot().reps.total, 0);
});

test("a long camera gap resets an incomplete balance hold", () => {
  const tracker = new ExerciseTracker(getExercise("single-leg-stance")!, { side: "right" });
  for (let t = 0; t <= 3000; t += 30) {
    tracker.update(makeFrame(t, { liftR: 0.1 }));
  }
  assert.ok(tracker.snapshot().holdSeconds > 1);
  tracker.update(makeFrame(4500, { liftR: 0.1 }));
  assert.equal(tracker.snapshot().holdSeconds, 0);
  assert.equal(tracker.snapshot().holdsCompleted, 0);
});

test("short visibility loss does not add unobserved hold time", () => {
  const tracker = new ExerciseTracker(getExercise("single-leg-stance")!, { side: "right" });
  for (let t = 0; t <= 3000; t += 30) tracker.update(makeFrame(t, { liftR: 0.1 }));
  const before = tracker.snapshot().holdSeconds;
  const hidden = makeFrame(3100, { liftR: 0.1 });
  hidden.image.forEach(p => { p.visibility = 0; });
  tracker.update(hidden);
  tracker.update(makeFrame(3200, { liftR: 0.1 }));
  assert.equal(tracker.snapshot().holdSeconds, before);
});
