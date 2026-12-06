// Front-view squat whose straight standing knee reads short of the definition's rest (168 deg).
// On real squat videos (Mendeley multi-view dataset, CC BY 4.0; CDC half squat, public domain) a
// visibly straight standing knee read 142-157 deg in 3D on the full and lite models, so the rep never
// "returned" and every later rep was lost: 0 of 13-17 reps on several subjects. RepRule.restAdapt lets
// the start/return thresholds follow the person's own resting value (bounded); depth targets stay put.
import assert from "node:assert/strict";
import { test } from "node:test";
import { ExerciseTracker } from "../src/tracker.ts";
import { getExercise } from "../src/exercises/index.ts";
import { makeFrame } from "./synthetic.ts";

const DT = 66; // 15 fps, as in the recordings

/** Knee flexion profile (0 = straight): `stand` = flexion the 3D model reports when standing. */
function feed(profile: (t: number) => number, ms: number) {
  const tr = new ExerciseTracker(getExercise("squat")!);
  for (let t = 0; t <= ms; t += DT) tr.update(makeFrame(t, { kneeFlex: profile(t) }));
  return tr.finish();
}

/** Continuous squats: standing reading 180-stand deg, down to 80 deg, no pause at the top. */
function continuous(stand: number, periodMs = 1800, reps = 8, wobble = 0) {
  return (t: number) => {
    if (t < 1500) return stand;
    const k = Math.floor((t - 1500) / periodMs);
    if (k >= reps) return stand;
    const ph = ((t - 1500) % periodMs) / periodMs;
    let f = stand + (100 - stand) * (0.5 - 0.5 * Math.cos(ph * 2 * Math.PI));
    if (wobble && ph > 0.35 && ph < 0.65) f -= wobble * (0.5 - 0.5 * Math.cos(((ph - 0.35) / 0.3) * 6 * Math.PI));
    return f;
  };
}

test("squat: knees that read 150 deg when straight, continuous reps without a pause, are all counted", () => {
  const r = feed(continuous(30), 1500 + 8 * 1800 + 1500);
  assert.equal(r.reps.length, 8, `reps ${r.reps.length}`);
  assert.ok(r.reps.every((x) => x.full));
});

test("squat: knees that read 150 deg when straight, with a pause at the top, are all counted", () => {
  // 1.2 s stand between reps: the resting value is learned and the return threshold follows it.
  const prof = (t: number) => {
    if (t < 1500) return 30;
    const u = (t - 1500) % 3000;
    if (t >= 1500 + 6 * 3000) return 30;
    return u < 1800 ? 30 + 70 * (0.5 - 0.5 * Math.cos((u / 1800) * 2 * Math.PI)) : 30;
  };
  const r = feed(prof, 1500 + 6 * 3000 + 1000);
  assert.equal(r.reps.length, 6, `reps ${r.reps.length}`);
});

test("squat: wobbling at the bottom does not split one rep into several", () => {
  // +-15 deg bobbing three times at the bottom of every rep.
  const r = feed(continuous(30, 2400, 5, 15), 1500 + 5 * 2400 + 1500);
  assert.equal(r.reps.length, 5, `reps ${r.reps.length}`);
});

test("squat: small bobbing near the top is not counted as reps", () => {
  // 150 <-> 132 deg (partial threshold is 134): never a real squat.
  const r = feed((t) => (t < 1500 ? 30 : 30 + 18 * (0.5 - 0.5 * Math.cos(((t - 1500) / 1500) * 2 * Math.PI))), 15000);
  assert.equal(r.reps.length, 0, `reps ${r.reps.length}`);
});

test("squat: the depth target is unchanged; shallow continuous squats stay partial", () => {
  // Down to 120 deg only (target 100): counted, but not as full reps.
  const prof = (t: number) => {
    if (t < 1500 || t >= 1500 + 6 * 1800) return 30;
    const ph = ((t - 1500) % 1800) / 1800;
    return 30 + 30 * (0.5 - 0.5 * Math.cos(ph * 2 * Math.PI));
  };
  const r = feed(prof, 1500 + 6 * 1800 + 1500);
  assert.ok(r.reps.length >= 5, `reps ${r.reps.length}`);
  assert.ok(r.reps.every((x) => !x.full));
});

test("squat: a person whose knees read straight (175 deg) still uses the normal thresholds", () => {
  const r = feed(continuous(5), 1500 + 6 * 1800 + 1500);
  assert.equal(r.reps.length, 6, `reps ${r.reps.length}`);
});
