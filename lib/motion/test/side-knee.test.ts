// Side-view straight-knee checks. On a real side-view recording (licensed squat video, 3 pose models)
// visibly straight standing legs read 155-157 deg in 3D on the full model, so a 160 deg 3D check
// ("keep your knee straight" in calf raises) fired on every straight-standing frame; in the image
// plane they read 166-175 deg. Knee flexion seen side-on happens in the image plane.
import assert from "node:assert/strict";
import { test } from "node:test";
import { getExercise } from "../src/exercises/index.ts";
import { LM } from "../src/landmarks.ts";
import { makeFrame } from "./synthetic.ts";
import type { PoseFrame } from "../src/types.ts";

const kneeRule = (id: string) => getExercise(id)!.faults.find((f) => f.id === "knee-bent")!;

/** Side-on standing person; `depthErr` moves the right knee along the camera axis in world space only,
 *  `bendPx` moves it forward in the image and world (a real bend in the sagittal plane). */
function standing(o: { depthErr?: number; bend?: number } = {}): PoseFrame {
  const f = makeFrame(0, { turn: 90 });
  const k = f.world[LM.rightKnee]!;
  f.world[LM.rightKnee] = { ...k, z: k.z + (o.depthErr ?? 0) };
  if (o.bend) {
    // move the knee forward (toward the side the person faces) by `bend` metres in x, in both spaces
    f.world[LM.rightKnee] = { ...f.world[LM.rightKnee]!, x: k.x - o.bend };
    f.image[LM.rightKnee] = { ...f.image[LM.rightKnee]!, x: f.image[LM.rightKnee]!.x - o.bend / 2.4 };
  }
  return f;
}

for (const id of ["calf-raise", "hip-extension"]) {
  test(`${id}: depth error on a straight knee is not a bent knee (side view)`, () => {
    const f = standing({ depthErr: 0.15 }); // 3D knee ~ 134 deg, image 180
    assert.equal(kneeRule(id).test(f, "right"), false);
  });
  test(`${id}: a really bent knee is still flagged (side view)`, () => {
    const f = standing({ bend: 0.18 }); // ~136 deg in both planes
    assert.equal(kneeRule(id).test(f, "right"), true);
  });
}

test("front-view hip abduction keeps the 3D knee check (the knee bends toward the camera)", () => {
  const f = makeFrame(0);
  const k = f.world[LM.rightKnee]!;
  f.world[LM.rightKnee] = { ...k, z: k.z - 0.15 }; // bend toward the camera: invisible in the image
  assert.equal(kneeRule("hip-abduction").test(f, "right"), true);
});

// Seated knee extension: the knee-extension metric is measured in the image plane. On a licensed
// leg-extension video (CC BY-SA 4.0, oblique camera, 4 reps to a near-straight knee) the 3D reading of the
// extended knee was 130-158 deg on the full model (target 165), and its view-gate turn swung with every
// extension; image peaks were 167-171 / 155-158 / 167 deg (full / lite / heavy), cross-model spread 8.5 vs
// 20.3 deg. Sit-to-stand stays 3D: on a fast side-view squat proxy the image plane lost short reps.
test("seated knee extension: depth error on a straight knee does not lower the reading", () => {
  const def = getExercise("seated-knee-extension")!;
  const v = def.metric.compute(standing({ depthErr: 0.08 }), "right", { baseline: null })!;
  assert.ok(v >= 165, `reading ${v}`);
});

test("seated knee extension: a really bent knee still reads as bent", () => {
  const def = getExercise("seated-knee-extension")!;
  const v = def.metric.compute(standing({ bend: 0.18 }), "right", { baseline: null })!;
  assert.ok(v < 145, `reading ${v}`);
});
