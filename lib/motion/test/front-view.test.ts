// Front-view shoulder abduction from a real recording (2026-12-05, phone camera, 5 bilateral
// raises): abduction moves the arm in the coronal plane, which is the image plane for a person
// facing the camera. MediaPipe's world depth made the per-rep peak depend on the model (heavy
// read one visibly overhead arm 20 deg lower than the other; spread across models 14.3 deg in 3D
// vs 3.4 deg in the image plane), and bent straight arms enough to raise "keep your elbow
// straight" on arms that were straight in the video.
import assert from "node:assert/strict";
import { test } from "node:test";
import { ExerciseTracker } from "../src/tracker.ts";
import { getExercise } from "../src/exercises/index.ts";
import { LM } from "../src/landmarks.ts";
import { makeFrame } from "./synthetic.ts";
import type { PoseFrame } from "../src/types.ts";

const RAD = Math.PI / 180;
const FORE = 0.27;

/**
 * Facing the camera, both arms abducted to `abd` degrees. `depthErr` adds a world-z error to the
 * right elbow only; `elbow` (180 = straight) bends the right forearm upward within the coronal plane.
 */
function raise(t: number, abd: number, o: { depthErr?: number; elbow?: number } = {}): PoseFrame {
  const f = makeFrame(t, { abdL: abd, abdR: abd });
  const el = f.world[LM.rightElbow]!;
  if (o.elbow !== undefined) {
    const a = (abd + (180 - o.elbow)) * RAD;
    const wr = { x: el.x - FORE * Math.sin(a), y: el.y + FORE * Math.cos(a), z: el.z, visibility: 0.99 };
    f.world[LM.rightWrist] = wr;
    f.world[LM.rightIndex] = { ...wr };
    for (const i of [LM.rightWrist, LM.rightIndex]) f.image[i] = { x: 0.5 + wr.x / 2.4, y: 0.55 + wr.y / 2.4, z: wr.z, visibility: 0.99 };
  }
  if (o.depthErr) f.world[LM.rightElbow] = { ...el, z: el.z + o.depthErr };
  return f;
}

/** Three raises 0 -> 165 -> 0 deg, 2.4 s each, at 30 fps. */
function session(o: Parameters<typeof raise>[2] = {}) {
  const tr = new ExerciseTracker(getExercise("shoulder-abduction")!);
  let t = 0;
  for (; t < 1500; t += 33) tr.update(raise(t, 0, o));
  const cues: string[] = [];
  for (let r = 0; r < 3; r++) {
    for (let k = 0; k <= 72; k++, t += 33) {
      const a = 165 * (0.5 - 0.5 * Math.cos((k / 72) * 2 * Math.PI));
      for (const ev of tr.update(raise(t, a, o))) if (ev.type === "fault") cues.push(`${ev.fault.id}:${ev.side}`);
    }
    for (let k = 0; k < 15; k++, t += 33) tr.update(raise(t, 0, o));
  }
  return { s: tr.snapshot(), cues };
}

test("front-view abduction: depth error on one elbow gives no cue and symmetric full reps", () => {
  const { s, cues } = session({ depthErr: 0.15 }); // 3D: right elbow ~125 deg, elevation ~25 deg low
  assert.deepEqual(cues, []);
  assert.equal(s.reps.left, 3);
  assert.equal(s.reps.right, 3);
  assert.equal(s.reps.fullLeft, 3);
  assert.equal(s.reps.fullRight, 3);
});

test("front-view abduction: a really bent elbow is still corrected", () => {
  const { s, cues } = session({ elbow: 100 });
  assert.ok(cues.includes("elbow-bent:right"));
  assert.ok(!cues.includes("elbow-bent:left"));
  assert.equal(s.reps.fullRight, 0);
  assert.equal(s.reps.fullLeft, 3);
});
