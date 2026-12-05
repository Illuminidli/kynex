import assert from "node:assert/strict";
import { test } from "node:test";
import { ExerciseTracker, inBox } from "../src/tracker.ts";
import { getExercise } from "../src/exercises/index.ts";
import { LM } from "../src/landmarks.ts";
import { makeFrame } from "./synthetic.ts";

test("a guessed in-frame ankle cannot satisfy the full-body setup", () => {
  const frame = makeFrame(0);
  assert.equal(inBox(frame, "standing"), true);
  frame.image[LM.leftAnkle]!.visibility = 0.01;
  assert.equal(inBox(frame, "standing"), false);
  assert.equal(inBox(frame, "standing", 0, "upper"), true);
});

test("setup waits for visible exercise-required landmarks outside the body-box list", () => {
  const def = getExercise("shoulder-abduction")!;
  const tracker = new ExerciseTracker({
    ...def,
    required: () => [LM.leftShoulder, LM.leftElbow, LM.leftWrist],
  }, { placement: true, framing: "upper" });
  for (let t = 0; t <= 1500; t += 30) {
    const frame = makeFrame(t);
    frame.image[LM.leftWrist]!.visibility = 0;
    tracker.update(frame);
  }
  assert.equal(tracker.snapshot().placed, false);
  for (let t = 1530; t <= 3000; t += 30) tracker.update(makeFrame(t));
  assert.equal(tracker.snapshot().placed, true);
});

test("non-finite visibility cannot mark a guessed body point ready", () => {
  const frame = makeFrame(0);
  frame.image[LM.nose]!.visibility = NaN;
  assert.equal(inBox(frame, "standing"), false);
});
