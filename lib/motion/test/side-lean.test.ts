// Sideways-lean fault and camera projection. On a licensed front/slightly-oblique half-squat video
// (CDC, public domain) the trunk's forward flexion projected to a 20-26 deg sideways image lean on
// every rep, on all three pose models, and "Stay tall, don't lean" fired although the squat showed no
// sideways lean. In those frames the shoulder line tilted AGAINST the apparent lean; on 60 licensed
// side-bend videos (8 subjects, front + diagonal cameras) a genuine sideways bend tilted it WITH the lean
// in 99% of frames. These tests pin both behaviours and keep a level-shoulder lean (hip shift) a fault.
import assert from "node:assert/strict";
import { test } from "node:test";
import { trunkSideLean, shoulderLineAgreement, trunkLean } from "../src/exercises/helpers.ts";
import { LM } from "../src/landmarks.ts";
import { makeFrame } from "./synthetic.ts";
import type { PoseFrame } from "../src/types.ts";

const RAD = Math.PI / 180;

/**
 * Person facing the camera (their left shoulder/hip on the image right). The trunk leans `lean` deg
 * toward the image right; the shoulder line is rotated `tilt` deg (positive = image-right end lower,
 * i.e. the way a genuine bend toward the image right tilts it).
 */
function posed(lean: number, tilt: number): PoseFrame {
  const f = makeFrame(0);
  const A = f.aspect;
  const hip = { x: 0.5, y: 0.6 }, torso = 0.25, half = 0.08;
  const s = { x: hip.x + (torso * Math.sin(lean * RAD)) / A, y: hip.y - torso * Math.cos(lean * RAD) };
  const put = (i: number, x: number, y: number) => (f.image[i] = { x, y, z: 0, visibility: 0.99 });
  put(LM.leftHip, hip.x + half / A, hip.y);
  put(LM.rightHip, hip.x - half / A, hip.y);
  put(LM.leftShoulder, s.x + (half * Math.cos(tilt * RAD)) / A, s.y + half * Math.sin(tilt * RAD));
  put(LM.rightShoulder, s.x - (half * Math.cos(tilt * RAD)) / A, s.y - half * Math.sin(tilt * RAD));
  return f;
}

const rule = trunkSideLean(12);
const fires = (f: PoseFrame) => rule.test(f, "left");

test("side lean: geometry helpers read the posed lean and shoulder tilt", () => {
  const f = posed(20, 30);
  assert.ok(Math.abs(trunkLean(f) - 20) < 0.5, `lean ${trunkLean(f)}`);
  assert.ok(Math.abs(shoulderLineAgreement(f, trunkLean(f)) - 30) < 0.5);
  const g = posed(-20, -30);
  assert.ok(Math.abs(shoulderLineAgreement(g, trunkLean(g)) - 30) < 0.5);
});

test("side lean: a genuine sideways bend (shoulder line tilts with the trunk) is flagged both ways", () => {
  for (const s of [1, -1]) for (const lean of [15, 25, 40]) assert.ok(fires(posed(s * lean, s * lean * 1.5)), `lean ${s * lean}`);
});

test("side lean: a level-shoulder lean (sideways hip shift) is still flagged", () => {
  assert.ok(fires(posed(20, 0)));
  assert.ok(fires(posed(-20, 0)));
});

test("side lean: oblique-camera projection of forward flexion (shoulder line tilts against the lean) is not flagged", () => {
  // Measured at the CDC squat bottoms: lean ~ -23 deg, shoulder line ~ 11-14 deg against it.
  for (const s of [1, -1]) {
    assert.ok(!fires(posed(s * 23, -s * 12)), `lean ${s * 23}`);
    assert.ok(!fires(posed(s * 26, -s * 14)), `lean ${s * 26}`);
  }
});

test("side lean: small upright readings never fire", () => {
  assert.ok(!fires(posed(8, 8)));
  assert.ok(!fires(posed(-8, -20)));
});
