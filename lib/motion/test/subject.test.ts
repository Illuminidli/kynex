import assert from "node:assert/strict";
import { test } from "node:test";
import { PoseSubjectGuard } from "../src/subject.ts";
import { makeFrame } from "./synthetic.ts";

function shifted(dx: number) {
  const f = makeFrame(0);
  return { ...f, image: f.image.map(p => ({ ...p, x: p.x + dx })) };
}

test("requires an unambiguous initial subject", () => {
  const guard = new PoseSubjectGuard();
  const a = shifted(0), b = shifted(0.3);
  assert.equal(guard.select([a,b]), null);
  assert.equal(guard.select([a]), a);
});

test("candidate array order cannot select the background person", () => {
  const guard = new PoseSubjectGuard();
  guard.select([shifted(0)]);
  const patient = shifted(0.02), other = shifted(0.3);
  assert.equal(guard.select([other,patient]), patient);
  assert.equal(guard.select([patient,other]), patient);
});

test("overlapping candidates and missing subjects are not counted", () => {
  const guard = new PoseSubjectGuard();
  const patient = shifted(0);
  guard.select([patient]);
  assert.equal(guard.select([shifted(0.01), shifted(-0.01)]), null);
  assert.equal(guard.select([]), null);
  assert.equal(guard.select([shifted(0.3)]), null);
  assert.equal(guard.select([patient]), patient);
});

test("restart clears previous spatial lock", () => {
  const guard = new PoseSubjectGuard();
  guard.select([shifted(0)]);
  guard.reset();
  const newPatient = shifted(0.3);
  assert.equal(guard.select([newPatient]), newPatient);
});
