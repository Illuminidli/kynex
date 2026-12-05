import type { PoseFrame } from "./types.ts";

type Anchor = { x: number; y: number; scale: number };
const TORSO = [11, 12, 23, 24];

/** A spatial continuity guard, not biometric identity recognition.
 * The first lock requires one unambiguous pose. When candidates overlap or
 * disappear, return null rather than silently adopting another person.
 */
export class PoseSubjectGuard {
  private anchor: Anchor | null = null;

  reset(): void { this.anchor = null; }

  private describe(frame: PoseFrame): Anchor | null {
    const points = TORSO.map(i => frame.image[i]);
    if (points.some(p => !p || !Number.isFinite(p.x) || !Number.isFinite(p.y) ||
      !Number.isFinite(p.visibility ?? 1) || (p.visibility ?? 1) < 0.2 ||
      p.x < 0 || p.x > 1 || p.y < 0 || p.y > 1)) return null;
    const a = points[0]!, b = points[1]!, c = points[2]!, d = points[3]!;
    const aspect = Number.isFinite(frame.aspect) && frame.aspect > 0 ? frame.aspect : 1;
    const sx = (a.x + b.x) * aspect / 2, sy = (a.y + b.y) / 2;
    const hx = (c.x + d.x) * aspect / 2, hy = (c.y + d.y) / 2;
    const scale = Math.hypot(sx - hx, sy - hy);
    if (scale < 0.025) return null;
    return { x: (sx + hx) / 2, y: (sy + hy) / 2, scale };
  }

  select(frames: readonly PoseFrame[]): PoseFrame | null {
    if (!this.anchor) {
      if (frames.length !== 1) return null;
      const a = this.describe(frames[0]!);
      if (!a) return null;
      this.anchor = a;
      return frames[0]!;
    }
    const previous = this.anchor;
    const candidates = frames.flatMap(frame => {
      const a = this.describe(frame);
      if (!a) return [];
      const ratio = a.scale / previous.scale;
      const distance = Math.hypot(a.x - previous.x, a.y - previous.y) / previous.scale;
      // Conservative gates; deliberately do not expand indefinitely after loss.
      if (ratio < 0.55 || ratio > 1.8 || distance > 0.85) return [];
      return [{ frame, a, score: distance + 0.4 * Math.abs(Math.log(ratio)) }];
    }).sort((a, b) => a.score - b.score);
    const best = candidates[0];
    if (!best || (candidates[1] && candidates[1].score - best.score < 0.25)) return null;
    this.anchor = best.a;
    return best.frame;
  }
}
