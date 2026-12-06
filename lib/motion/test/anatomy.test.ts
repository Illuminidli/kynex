import assert from "node:assert/strict";
import { test } from "node:test";
import { SegmentLengthGuard } from "../src/anatomy.ts";
import { PoseSmoother } from "../src/filters.ts";
import { hiddenLandmarks } from "../src/geometry.ts";
import { LM } from "../src/landmarks.ts";
import type { PoseFrame } from "../src/types.ts";
import { makeFrame, type PoseParams } from "./synthetic.ts";

const DT = 33;
/** Warm the smoother up with ordinary frames so every segment has a reference. */
function warm(s: PoseSmoother, frames = 20, o: PoseParams = {}): number {
  for (let k = 0; k < frames; k++) s.apply(makeFrame(k * DT, o));
  return frames * DT;
}
const vis = (f: PoseFrame, i: number) => f.image[i]!.visibility;

test("ordinary squat, arm raise and turning never trip the bone-length check", () => {
  const s = new PoseSmoother({ segmentGuard: true });
  for (let k = 0; k < 120; k++) {
    const ph = (k / 120) * 2 * Math.PI;
    const f = makeFrame(k * DT, {
      kneeFlex: 45 - 45 * Math.cos(ph), abdL: 85 - 85 * Math.cos(ph), abdR: 40, turn: (k / 120) * 90,
    });
    const r = s.apply(f);
    for (const j of [LM.leftKnee, LM.rightKnee, LM.leftWrist, LM.leftElbow, LM.leftAnkle, LM.leftHip]) {
      assert.equal(vis(r, j), 0.99, `frame ${k} joint ${j} wrongly withheld`);
    }
  }
});

test("a mislocated knee is withheld; its hip and ankle stay observed", () => {
  const s = new PoseSmoother({ segmentGuard: true });
  const t = warm(s);
  const f = makeFrame(t);
  f.world[LM.leftKnee]!.y -= 0.25;     // knee guessed 25 cm too high (thigh 44 %, shin 156 %); image unchanged
  const r = s.apply(f);
  assert.equal(vis(r, LM.leftKnee), 0, "knee withheld");
  assert.deepEqual(hiddenLandmarks(r, [LM.leftKnee]), [LM.leftKnee]);
  assert.equal(vis(r, LM.leftHip), 0.99, "hip not blamed");
  assert.equal(vis(r, LM.leftAnkle), 0.99, "ankle not blamed");
  assert.equal(vis(s.apply(makeFrame(t + DT)), LM.leftKnee), 0.99, "recovers when the knee is right again");
});

test("a mislocated wrist is withheld; the elbow stays observed", () => {
  const s = new PoseSmoother({ segmentGuard: true });
  const t = warm(s, 20, { abdL: 60 });
  const f = makeFrame(t, { abdL: 60 });
  f.world[LM.leftWrist]!.z += 0.3;
  const r = s.apply(f);
  assert.equal(vis(r, LM.leftWrist), 0);
  assert.equal(vis(r, LM.leftElbow), 0.99);
  assert.equal(vis(r, LM.leftShoulder), 0.99);
});

test("nothing is judged before this person's own lengths are learned", () => {
  const s = new PoseSmoother({ segmentGuard: true });
  s.apply(makeFrame(0));
  const f = makeFrame(DT);
  f.world[LM.leftKnee]!.y -= 0.25;
  assert.equal(vis(s.apply(f), LM.leftKnee), 0.99);
});

test("atypical but consistent anatomy is never flagged (references are patient-relative)", () => {
  const s = new PoseSmoother({ segmentGuard: true });
  const short = (t: number) => {   // left forearm 40 % shorter than the synthetic norm, every frame
    const f = makeFrame(t, { abdL: 30 });
    const e = f.world[LM.leftElbow]!, w = f.world[LM.leftWrist]!;
    w.x = e.x + (w.x - e.x) * 0.6; w.y = e.y + (w.y - e.y) * 0.6; w.z = e.z + (w.z - e.z) * 0.6;
    return f;
  };
  for (let k = 0; k < 90; k++) assert.equal(vis(s.apply(short(k * DT)), LM.leftWrist), 0.99, `frame ${k}`);
});

test("a persistent error does not teach itself into the reference", () => {
  const g = new SegmentLengthGuard();
  const observed = new Array(33).fill(true);
  for (let k = 0; k < 20; k++) g.check(makeFrame(k * DT).world, observed);
  for (let k = 20; k < 120; k++) {
    const f = makeFrame(k * DT);
    f.world[LM.leftKnee]!.y -= 0.25;
    assert.ok(g.check(f.world, observed).has(LM.leftKnee), `frame ${k}: still flagged`);
  }
});

test("unobserved landmarks are not judged and do not blame their neighbours", () => {
  const g = new SegmentLengthGuard();
  const observed = new Array(33).fill(true);
  for (let k = 0; k < 20; k++) g.check(makeFrame(k * DT).world, observed);
  const f = makeFrame(20 * DT);
  f.world[LM.leftKnee]!.y -= 0.25;
  observed[LM.leftKnee] = false;          // e.g. already rejected as off-screen
  assert.equal(g.check(f.world, observed).size, 0);
});

test("the bone-length check is off by default: an inconsistent knee stays observed", () => {
  const s = new PoseSmoother();
  const t = warm(s);
  const f = makeFrame(t);
  f.world[LM.leftKnee]!.y -= 0.25;
  assert.equal(vis(s.apply(f), LM.leftKnee), 0.99);
});
