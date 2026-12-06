// Side-view regressions from a real shoulder-flexion recording (2026-12-05, phone camera, 7 reps):
//  - the working side was locked from the first frame (a close-up / facing the camera), which
//    locked the far, hidden arm for the whole session;
//  - MediaPipe's world depth bent visibly straight arms (3D elbow ~143 deg) and read the overhead
//    arm 20-30 deg low on one model, giving false "keep your elbow straight" cues and partial reps.
import assert from "node:assert/strict";
import { test } from "node:test";
import { ExerciseTracker } from "../src/tracker.ts";
import { getExercise } from "../src/exercises/index.ts";
import { LM } from "../src/landmarks.ts";
import { makeFrame } from "./synthetic.ts";
import type { PoseFrame } from "../src/types.ts";

const RAD = Math.PI / 180;
const UPPER = 0.3, FORE = 0.27;

/**
 * Side-on person (turn 90) raising the right arm forward to `elev` degrees, elbow angle `elbow`
 * (180 = straight), bent within the sagittal = image plane. `depthErr` adds a world-z error to the
 * elbow only (depth is what the camera sees worst), `farVis` sets the far (left) side visibility.
 */
function flex(t: number, elev: number, o: { elbow?: number; depthErr?: number; farVis?: number } = {}): PoseFrame {
  const f = makeFrame(t, { turn: 90 });
  const sh = f.world[LM.rightShoulder]!;
  const a = elev * RAD;
  const bend = (180 - (o.elbow ?? 180)) * RAD; // forearm rotates further forward/up
  const el = { x: sh.x - UPPER * Math.sin(a), y: sh.y + UPPER * Math.cos(a), z: sh.z + (o.depthErr ?? 0), visibility: 0.99 };
  const wr = { x: el.x - FORE * Math.sin(a + bend), y: el.y + FORE * Math.cos(a + bend), z: sh.z, visibility: 0.99 };
  f.world[LM.rightElbow] = el;
  f.world[LM.rightWrist] = wr;
  f.world[LM.rightIndex] = { ...wr };
  for (const i of [LM.rightElbow, LM.rightWrist, LM.rightIndex]) {
    const q = f.world[i]!;
    f.image[i] = { x: 0.5 + q.x / 2.4, y: 0.55 + q.y / 2.4, z: q.z, visibility: 0.99 };
  }
  const far = o.farVis ?? 0.3; // the far side is less visible from the side
  for (const i of [LM.leftShoulder, LM.leftElbow, LM.leftWrist, LM.leftHip, LM.leftKnee, LM.leftAnkle]) {
    f.image[i]!.visibility = far;
    f.world[i]!.visibility = far;
  }
  return f;
}

/** Three reps 0 -> 170 -> 0 deg, 2.4 s each, at 30 fps. */
function reps(tr: ExerciseTracker, t0: number, o: Parameters<typeof flex>[2] = {}) {
  const cues: string[] = [];
  let t = t0;
  for (let r = 0; r < 3; r++) {
    for (let k = 0; k <= 72; k++, t += 33) {
      const e = 170 * (0.5 - 0.5 * Math.cos((k / 72) * 2 * Math.PI));
      for (const ev of tr.update(flex(t, e, o))) if (ev.type === "fault") cues.push(ev.fault.id);
    }
    for (let k = 0; k < 15; k++, t += 33) tr.update(flex(t, 0, o));
  }
  return { t, cues };
}

test("unilateral side is chosen when the exercise starts, not from the first frame", () => {
  const tr = new ExerciseTracker(getExercise("shoulder-flexion")!);
  let t = 0;
  // Setting the phone down / facing the camera: the LEFT side looks nearer.
  for (; t < 1500; t += 33) {
    const f = makeFrame(t);
    for (const i of [LM.rightShoulder, LM.rightElbow, LM.rightWrist, LM.rightHip, LM.rightKnee, LM.rightAnkle]) f.image[i]!.visibility = 0.6;
    tr.update(f);
  }
  // Then side-on, right arm nearest, far arm hidden.
  for (; t < 3000; t += 33) tr.update(flex(t, 0, { farVis: 0.05 }));
  reps(tr, t, { farVis: 0.05 });
  const s = tr.snapshot();
  assert.equal(s.reps.total, 3);
  assert.equal(s.reps.right, 3);
});

test("depth error on a straight arm gives no elbow cue and full reps (side view)", () => {
  const tr = new ExerciseTracker(getExercise("shoulder-flexion")!);
  for (let t = 0; t < 1500; t += 33) tr.update(flex(t, 0, { depthErr: 0.12 }));
  const { cues } = reps(tr, 1500, { depthErr: 0.12 }); // 3D elbow reads ~134 deg, image 180
  const s = tr.snapshot();
  assert.deepEqual(cues, []);
  assert.equal(s.reps.total, 3);
  assert.equal(s.reps.full, 3);
});

test("a really bent elbow is still corrected (side view)", () => {
  const tr = new ExerciseTracker(getExercise("shoulder-flexion")!);
  for (let t = 0; t < 1500; t += 33) tr.update(flex(t, 0, { elbow: 100 }));
  const { cues } = reps(tr, 1500, { elbow: 100 });
  assert.ok(cues.includes("elbow-bent"));
  assert.equal(tr.snapshot().reps.full, 0);
});
