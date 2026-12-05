import assert from "node:assert/strict";
import { test } from "node:test";
import { PoseSmoother } from "../src/filters.ts";
import { LM } from "../src/landmarks.ts";
import { makeFrame } from "./synthetic.ts";

const joint = LM.leftWrist;
function spike(t: number) {
  const f = makeFrame(t);
  f.image[joint]!.x -= 0.4;
  f.world[joint]!.x -= 0.9;
  return f;
}

test("high-confidence simultaneous image and world spike is quarantined", () => {
  const s = new PoseSmoother();
  s.apply(makeFrame(0));
  const f = spike(33);
  const r = s.apply(f);
  assert.equal(r.image[joint]!.visibility, 0);
  assert.equal(r.world[joint]!.visibility, 0);
  assert.equal(f.image[joint]!.visibility, 0.99);
  assert.equal(s.apply(makeFrame(66)).image[joint]!.visibility, 0.99);
});

test("persistent consistent displacement can reacquire without stale smoothing", () => {
  const s = new PoseSmoother();
  s.apply(makeFrame(0));
  s.apply(spike(33));
  const f = spike(66);
  const r = s.apply(f);
  assert.deepEqual(r.image[joint], f.image[joint]);
  assert.deepEqual(r.world[joint], f.world[joint]);
});

test("ordinary exercise motion remains observable", () => {
  const s = new PoseSmoother();
  for (let t = 0; t <= 1000; t += 33) {
    const r = s.apply(makeFrame(t, { abdL: t * 0.12 }));
    assert.equal(r.image[joint]!.visibility, 0.99);
  }
});

test("isolated world-space changes do not trigger dual-space spike guard", () => {
  const s = new PoseSmoother();
  s.apply(makeFrame(0));
  const f = makeFrame(33);
  f.world[joint]!.z += 0.8;
  assert.equal(s.apply(f).image[joint]!.visibility, 0.99);
});

test("reset removes temporal history", () => {
  const s = new PoseSmoother();
  s.apply(makeFrame(0));
  s.reset();
  const f = spike(33);
  assert.deepEqual(s.apply(f).image[joint], f.image[joint]);
});
