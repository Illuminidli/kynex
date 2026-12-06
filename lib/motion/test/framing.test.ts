import assert from "node:assert/strict";
import { test } from "node:test";
import { ExerciseTracker, inBox } from "../src/tracker.ts";
import { getExercise } from "../src/exercises/index.ts";
import { LM } from "../src/landmarks.ts";
import { makeFrame } from "./synthetic.ts";

test("placement is positional: a low-visibility ankle inside the box does not block setup", () => {
  const frame = makeFrame(0);
  frame.image[LM.leftAnkle]!.visibility = 0.01;
  assert.equal(inBox(frame, "standing"), true);
});

test("an unseen wrist does not block setup; measurement still waits for it", () => {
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
  const s = tracker.snapshot();
  assert.equal(s.placed, true, "in the box and in the start position");
  assert.equal(s.status, "not-visible", "but nothing is measured without the wrist");
});

test("non-finite coordinates cannot place a body point in the box", () => {
  const frame = makeFrame(0);
  frame.image[LM.nose]!.x = NaN;
  assert.equal(inBox(frame, "standing"), false);
});
