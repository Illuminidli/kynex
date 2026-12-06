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
  const s = new PoseSmoother({ temporalGuard: true });
  s.apply(makeFrame(0));
  const f = spike(33);
  const r = s.apply(f);
  assert.equal(r.image[joint]!.visibility, 0);
  assert.equal(r.world[joint]!.visibility, 0);
  assert.equal(f.image[joint]!.visibility, 0.99);
  assert.equal(s.apply(makeFrame(66)).image[joint]!.visibility, 0.99);
});

test("persistent consistent displacement can reacquire without stale smoothing", () => {
  const s = new PoseSmoother({ temporalGuard: true });
  s.apply(makeFrame(0));
  s.apply(spike(33));
  const f = spike(66);
  const r = s.apply(f);
  assert.deepEqual(r.image[joint], f.image[joint]);
  assert.deepEqual(r.world[joint], f.world[joint]);
});

test("ordinary exercise motion remains observable", () => {
  const s = new PoseSmoother({ temporalGuard: true });
  for (let t = 0; t <= 1000; t += 33) {
    const r = s.apply(makeFrame(t, { abdL: t * 0.12 }));
    assert.equal(r.image[joint]!.visibility, 0.99);
  }
});

test("image-only teleport (world landmark unchanged) is quarantined, then reacquired", () => {
  const s = new PoseSmoother({ temporalGuard: true });
  s.apply(makeFrame(0));
  const f = makeFrame(33);
  f.image[joint]!.x -= 0.4;                       // 2D jumps 0.4 of the frame; world stays put
  assert.equal(s.apply(f).image[joint]!.visibility, 0, "spike frame excluded");
  assert.equal(s.apply(makeFrame(66)).image[joint]!.visibility, 0.99, "back on track: observed again");
  // A real, persistent 2D displacement is accepted on its second consistent frame (no lockout).
  const s2 = new PoseSmoother({ temporalGuard: true });
  s2.apply(makeFrame(0));
  const moved = (t: number) => { const g = makeFrame(t); g.image[joint]!.x -= 0.4; return g; };
  assert.equal(s2.apply(moved(33)).image[joint]!.visibility, 0);
  assert.equal(s2.apply(moved(66)).image[joint]!.visibility, 0.99);
});

test("fast but physically plausible image motion is never quarantined", () => {
  const s = new PoseSmoother({ temporalGuard: true });
  for (let k = 0; k <= 60; k++) {
    const f = makeFrame(k * 33);
    f.image[joint]!.x += 0.2 * Math.sin(k * 33 / 1000 * 2 * Math.PI * 2); // 2 Hz, peak ~2.5 frame-widths/s
    assert.equal(s.apply(f).image[joint]!.visibility, 0.99, `frame ${k}`);
  }
});

test("isolated world-space changes do not trigger dual-space spike guard", () => {
  const s = new PoseSmoother({ temporalGuard: true });
  s.apply(makeFrame(0));
  const f = makeFrame(33);
  f.world[joint]!.z += 0.8;
  assert.equal(s.apply(f).image[joint]!.visibility, 0.99);
});

test("reset removes temporal history", () => {
  const s = new PoseSmoother({ temporalGuard: true });
  s.apply(makeFrame(0));
  s.reset();
  const f = spike(33);
  assert.deepEqual(s.apply(f).image[joint], f.image[joint]);
});

test("the temporal guard is off by default: no observation is rejected for moving", () => {
  const s = new PoseSmoother();
  s.apply(makeFrame(0));
  const f = makeFrame(33);
  f.image[LM.leftKnee]!.x -= 0.4;
  f.world[LM.leftKnee]!.x -= 0.4;
  assert.equal(s.apply(f).image[LM.leftKnee]!.visibility, 0.99);
});
