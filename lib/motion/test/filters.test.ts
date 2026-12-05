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

test("long detection gaps and nonmonotonic timestamps reset stale filter state", () => {
  const smoother = new PoseSmoother();
  smoother.apply(makeFrame(0));
  const next = makeFrame(600, { liftL: 0.1 });
  assert.deepEqual(smoother.apply(next), next);
  const restarted = makeFrame(10);
  assert.deepEqual(smoother.apply(restarted), restarted);
});
