import assert from "node:assert/strict";
import { test } from "node:test";
import { PoseSmoother } from "../src/filters.ts";
import { hiddenLandmarks } from "../src/geometry.ts";
import { LM } from "../src/landmarks.ts";
import { makeFrame } from "./synthetic.ts";

const joint = LM.leftAnkle;

test("raw off-screen landmarks cannot be smoothed back into the measurement area", () => {
  const smoother = new PoseSmoother();
  smoother.apply(makeFrame(0));
  const outside = makeFrame(33);
  outside.image[joint]!.y = 1.2;
  const result = smoother.apply(outside);
  assert.equal(result.image[joint]!.visibility, 0);
  assert.equal(result.image[joint]!.y, 1.2);
  assert.deepEqual(hiddenLandmarks(result, [joint]), [joint]);
  assert.equal(outside.image[joint]!.visibility, 0.99, "input unchanged");
});

test("low-confidence image coordinates do not contaminate 2D or 3D smoothing after recovery", () => {
  const smoother = new PoseSmoother();
  smoother.apply(makeFrame(0));
  const hidden = makeFrame(33);
  hidden.image[joint]!.visibility = 0.1;
  hidden.world[joint]!.x = 12;
  const rejected = smoother.apply(hidden);
  assert.equal(rejected.image[joint]!.visibility, 0);
  assert.equal(rejected.world[joint]!.visibility, 0);
  const recovered = makeFrame(66, { liftL: 0.1 });
  const result = smoother.apply(recovered);
  assert.deepEqual(result.image[joint], recovered.image[joint]);
  assert.deepEqual(result.world[joint], recovered.world[joint]);
});

test("unusable world landmarks invalidate the corresponding image landmark", () => {
  const smoother = new PoseSmoother();
  smoother.apply(makeFrame(0));
  const bad = makeFrame(33);
  bad.world[joint]!.z = NaN;
  assert.deepEqual(hiddenLandmarks(smoother.apply(bad), [joint]), [joint]);
  const low = makeFrame(66);
  low.world[joint]!.visibility = 0.1;
  assert.deepEqual(hiddenLandmarks(smoother.apply(low), [joint]), [joint]);
  const missing = makeFrame(99);
  missing.world.length = joint;
  assert.deepEqual(hiddenLandmarks(smoother.apply(missing), [joint]), [joint]);
});

test("normal valid observations still use One Euro smoothing", () => {
  const smoother = new PoseSmoother();
  const first = makeFrame(0);
  const next = makeFrame(33, { liftL: 0.1 });
  smoother.apply(first);
  const result = smoother.apply(next);
  assert.ok(result.image[joint]!.y < first.image[joint]!.y);
  assert.ok(result.image[joint]!.y > next.image[joint]!.y);
  assert.equal(result.image[joint]!.visibility, 0.99);
});

test("the smoother keeps up with a real-speed arm movement (low lag) but still damps jitter", () => {
  // An arm raise moves the wrist ~1 frame-height per second. With the former beta 0.05 the One Euro
  // cutoff hardly rose with speed: ~100 ms of lag on a real recording. Default beta 2: ~33 ms.
  const smoother = new PoseSmoother();
  let out = 0, inp = 0;
  for (let k = 0; k <= 15; k++) {
    const f = makeFrame(k * 33);
    inp = f.image[LM.leftWrist]!.y = 0.3 + k * 0.033; // 1.0 frame-height/s
    out = smoother.apply(f).image[LM.leftWrist]!.y;
  }
  assert.ok(inp - out < 0.033 * 1.5, `lag ${(inp - out) / 0.033} frames`);
  // Still: +/-0.004 alternating noise is damped by more than half.
  const still = new PoseSmoother();
  let maxDev = 0;
  for (let k = 0; k <= 60; k++) {
    const f = makeFrame(k * 33);
    f.image[LM.leftWrist]!.y = 0.5 + (k % 2 ? 0.004 : -0.004);
    if (k > 10) maxDev = Math.max(maxDev, Math.abs(still.apply(f).image[LM.leftWrist]!.y - 0.5));
    else still.apply(f);
  }
  assert.ok(maxDev < 0.002, `still deviation ${maxDev}`);
});

test("long detection gaps and nonmonotonic timestamps reset stale filter state", () => {
  const smoother = new PoseSmoother();
  smoother.apply(makeFrame(0));
  const next = makeFrame(600, { liftL: 0.1 });
  assert.deepEqual(smoother.apply(next), next);
  const restarted = makeFrame(10);
  assert.deepEqual(smoother.apply(restarted), restarted);
});
