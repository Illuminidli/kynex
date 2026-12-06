import type { PlanItem, SessionExerciseInput } from "@kynex/api-client-react";
import { boxFor, ExerciseTracker, framingFor, getDemo, type FaultRule, HOLD_CUE, VoiceCoach, type ExerciseDefinition, type LocalisedText, type PoseFrame, type SessionResult, type Side, type TrackerSnapshot } from "@kynex/motion";
import { useCallback, useEffect, useRef, useState } from "react";
import { keyPoints } from "../lib/keypoints.ts";
import { drawPose, useCamera } from "../lib/pose.ts";
import { PICTURE_EVERY_MS, PICTURE_WIDTH, pushRecent, type ReplayFrame } from "../lib/replay.ts";
import { ExerciseDemo } from "./demo/ExerciseDemo.tsx";
import { FormFix } from "./FormFix.tsx";
import { playSound } from "../lib/sounds.ts";
import { TrackRecorder } from "../lib/track.ts";
import { CameraRecorder } from "../lib/videos.ts";
import { isSpeaking, speak, stopSpeaking } from "../lib/voice.ts";
import { MOVED_DEG, UPRIGHT_DEG, useTilt } from "../lib/tilt.ts";

type Lang = "en" | "hi";
const W = (en: string, hi: string) => ({ en, hi });

/** Shortest gap between two spoken in-set lines, in ms. */
// Fewer spoken cues (approved 3 Dec): at least 6 s between in-set lines.
const VOICE_GAP_MS = 6000;

/** What one exercise produced, ready to save (the patient adds how it felt). */
export interface RunOutput {
  result: Omit<SessionExerciseInput, "itemId" | "exerciseSlug" | "feeling">;
  video: { blob: Blob; outline: number[][]; mirrored: boolean } | null;
}

interface Props {
  def: ExerciseDefinition;
  item: PlanItem;
  mode: "camera" | "manual";
  facing: "user" | "environment";
  lang: Lang;
  voiceOn: boolean;
  setVoiceOn: (v: boolean) => void;
  onFinish: (out: RunOutput) => void;
  /** Only offered when the camera can't start: count by tapping instead. */
  onManual?: () => void;
}

/** One side = a round of all the sets. One-side-at-a-time exercises prescribed "both" do left, then right. */
function roundsOf(def: ExerciseDefinition, item: PlanItem): (Side | undefined)[] {
  if (def.laterality !== "unilateral") return [undefined];
  return item.side === "both" ? ["left", "right"] : [item.side];
}

/** Only complete reps count (an incomplete one is announced and has to be done again). */
function countOf(def: ExerciseDefinition, s: TrackerSnapshot): number {
  if (def.kind !== "reps") return s.holdsCompleted;
  return def.laterality === "alternating" ? Math.min(s.reps.fullLeft, s.reps.fullRight) : s.reps.full;
}

const SIDE_WORD = { left: W("left side", "बायाँ"), right: W("right side", "दायाँ") };
const SIDE_LABEL = { left: W("Left side", "बायाँ हिस्सा"), right: W("Right side", "दायाँ हिस्सा") };

export function ExerciseRun(props: Props) {
  return props.mode === "camera" ? <CameraRun {...props} /> : <ManualRun {...props} />;
}

/* ================================================================ camera */

function CameraRun({ def, item, facing, lang, voiceOn, setVoiceOn, onFinish, onManual }: Props) {
  const rounds = roundsOf(def, item);
  const perSet = def.kind === "reps" ? (item.reps ?? def.dose.reps ?? 10) : 1;
  const holdSeconds = item.holdSeconds ?? def.dose.holdSeconds ?? def.hold?.targetSeconds ?? 20;
  const [phase, setPhase] = useState<"live" | "rest">("live");
  const [round, setRound] = useState(0);
  const [set, setSet] = useState(1);
  const [restLeft, setRestLeft] = useState(0);
  const [snap, setSnap] = useState<TrackerSnapshot | null>(null);
  const [tip, setTip] = useState<{ text: string; at: number } | null>(null);
  const [seen, setSeen] = useState(true);
  const [everPlaced, setEverPlaced] = useState(false);
  // The 3D guide (approved 5 Dec): one rep full screen first ("intro"), then a small window in a corner
  // like a video call ("pip"); tapping it shows one rep full screen again ("big"). Counting runs only in "pip".
  const [guide, setGuide] = useState<"intro" | "pip" | "big">("intro");
  const guideRef = useRef(guide);
  guideRef.current = guide;
  const [introKey, setIntroKey] = useState(0);
  const oneRepMs = Math.min(8000, Math.max(3000, (getDemo(def.id)?.seconds ?? 5) * 1000));

  const live = useRef({ phase, round, set, lang, voiceOn });
  live.current = { phase, round, set, lang, voiceOn };
  const tracker = useRef<ExerciseTracker | null>(null);
  const coach = useRef(new VoiceCoach());
  const setStart = useRef(0);
  const windows = useRef<{ set: number; side: Side | null; start: number; end: number }[]>([]);
  const results = useRef<{ r: SessionResult; side: Side | null }[]>([]);
  const track = useRef(new TrackRecorder());
  const recorder = useRef(new CameraRecorder());
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const lastUi = useRef(0);
  const lastSeen = useRef(performance.now());
  const startedAt = useRef(Date.now());
  const finished = useRef(false);
  // Form fix: the last two seconds of frames, which mistakes were shown in which set, and the pause.
  const recent = useRef<ReplayFrame[]>([]);
  const lastPicture = useRef(-Infinity);
  const picturePending = useRef(false);
  const faultShown = useRef(new Map<string, number>());
  const formFixOn = useRef(false);
  const [formFix, setFormFix] = useState<{ rule: FaultRule; joints: number[]; frames: ReplayFrame[]; full: boolean } | null>(null);
  const tipShownAt = useRef(new Map<string, number>());
  const everPlacedRef = useRef(false);
  // Phone level check: counting waits until the phone stands upright, and pauses if it moves later.
  const tilt = useTilt();
  const [level, setLevel] = useState<{ everOk: boolean; moved: boolean }>({ everOk: false, moved: false });
  const levelRef = useRef({ everOk: false, moved: false, badSince: null as number | null, goodSince: null as number | null });
  const levelOk = tilt.supported !== true || (level.everOk && !level.moved);
  const levelOkRef = useRef(levelOk);
  levelOkRef.current = levelOk;
  // Light check (advice only): too dark, or a bright window behind the person.
  const [light, setLight] = useState<"ok" | "dark" | "backlit" | null>(null);
  const lightAt = useRef(-Infinity);
  const lightCanvas = useRef<HTMLCanvasElement | null>(null);
  // Good reps (or holds) per side, for the left / right counts on screen.
  const sideDone = useRef<Record<Side, number>>({ left: 0, right: 0 });
  const framing = framingFor(def);
  const globalSet = (r: number, s: number) => r * item.sets + s;

  const say = useCallback((t: { en: string; hi: string }) => {
    if (live.current.voiceOn) speak(t, live.current.lang);
  }, []);

  // In-set voice lines (form cues, coach tips) go through one gate: never over a line still playing,
  // and at least VOICE_GAP_MS after the last one. A line that comes too soon is dropped (the text stays on screen).
  const lastSpokenAt = useRef(-Infinity);
  const sayInSet = (text: LocalisedText, now: number) => {
    if (!live.current.voiceOn || isSpeaking() || now - lastSpokenAt.current < VOICE_GAP_MS) return;
    lastSpokenAt.current = now;
    speak(text, live.current.lang);
  };

  const newTracker = useCallback(
    (side: Side | undefined) => {
      tracker.current = new ExerciseTracker(def, {
        placement: true,
        framing: framingFor(def),
        ...(side ? { side } : {}),
        ...(def.kind !== "reps" ? { overrides: { hold: { targetSeconds: holdSeconds } } } : {}),
      });
      coach.current = new VoiceCoach();
      setStart.current = 0;
    },
    [def, holdSeconds],
  );

  // Put the finished rounds together into one result.
  const finish = useCallback(
    async (status: "done" | "stopped") => {
      if (finished.current) return;
      finished.current = true;
      if (tracker.current) results.current.push({ r: tracker.current.finish(), side: rounds[live.current.round] ?? null });
      tracker.current = null;
      const setOf = (t: number) => windows.current.find((w) => t >= w.start - 200 && t <= w.end + 200)?.set ?? windows.current.at(-1)?.set ?? 1;
      const reps = results.current.flatMap(({ r }) =>
        r.reps.map((x) => ({
          set: setOf(x.startMs),
          side: x.side,
          startMs: Math.max(0, Math.round(track.current.rel(x.startMs))),
          endMs: Math.max(0, Math.round(track.current.rel(x.endMs))),
          peak: Math.round(x.peak * 10) / 10,
          progress: Math.round(x.progress * 100) / 100,
          full: x.full,
          heldMs: Math.round(x.heldMs),
          faults: x.faults,
          quality: Math.round(x.quality),
        })),
      );
      const holds = results.current.flatMap(({ r }) =>
        r.holds.map((h) => ({
          set: setOf(h.startMs),
          side: h.side,
          startMs: Math.max(0, Math.round(track.current.rel(h.startMs))),
          endMs: Math.max(0, Math.round(track.current.rel(h.endMs))),
          seconds: h.seconds,
          completed: h.completed,
          best: Math.round(h.best * 10) / 10,
          faults: h.faults,
          quality: Math.round(h.quality),
        })),
      );
      const faultCounts: Record<string, number> = {};
      for (const { r } of results.current) for (const [k, n] of Object.entries(r.faultCounts)) faultCounts[k] = (faultCounts[k] ?? 0) + n;
      // Best range across both sides: the one furthest toward the target.
      const goal = def.reps?.target ?? def.hold?.threshold ?? 0;
      const rest = def.reps?.rest ?? 0;
      const bests = results.current.flatMap(({ r }) => Object.values(r.best)).filter((v): v is number => typeof v === "number");
      const best = bests.length ? (goal < rest ? Math.min(...bests) : Math.max(...bests)) : null;
      const qs = [...reps.map((r) => r.quality), ...holds.map((h) => h.quality)];
      const vis = results.current.map(({ r }) => r.visibleRatio);
      const blob = await recorder.current.stop();
      stopSpeaking();
      onFinish({
        result: {
          mode: "camera",
          status,
          setsDone: windows.current.filter((w) => w.end > 0).length,
          repsFull: reps.filter((r) => r.full).length,
          repsPartial: reps.filter((r) => !r.full).length,
          holdsDone: holds.filter((h) => h.completed).length,
          best: best === null ? null : Math.round(best * 10) / 10,
          quality: qs.length ? Math.round(qs.reduce((a, b) => a + b, 0) / qs.length) : null,
          reps,
          holds,
          faultCounts,
          visibleRatio: vis.length ? Math.round((vis.reduce((a, b) => a + b, 0) / vis.length) * 100) / 100 : null,
          videoOnPhone: !!blob,
          durationSeconds: Math.round((Date.now() - startedAt.current) / 1000),
          track: track.current.encode(),
        },
        video: blob ? { blob, outline: recorder.current.outline, mirrored: facing === "user" } : null,
      });
    },
    [def, facing, onFinish, rounds],
  );

  // A set is done: rest, move to the next side, or finish.
  const endSet = useCallback(
    (now: number) => {
      const w = windows.current.at(-1);
      if (w) w.end = now;
      const { round: r, set: s } = live.current;
      const lastSet = s >= item.sets;
      const lastRound = r >= rounds.length - 1;
      if (lastSet && lastRound) {
        say(def.kind === "reps" ? W("Well done. Exercise complete.", "बहुत बढ़िया। व्यायाम पूरा।") : W("Hold complete. Well done.", "होल्ड पूरा। बहुत बढ़िया।"));
        void finish("done");
        return;
      }
      if (lastSet && tracker.current) {
        results.current.push({ r: tracker.current.finish(), side: rounds[r] ?? null });
        tracker.current = null;
      }
      const restS = item.restSeconds;
      setRestLeft(restS);
      setPhase("rest");
      // Nothing left over from the set (e.g. the last number) is said after "Set done".
      coach.current.clear();
      say(
        lastSet
          ? W(`Set done. Rest ${restS} seconds. Then the ${SIDE_WORD[rounds[r + 1]!].en}.`, `सेट पूरा। ${restS} सेकंड आराम। फिर ${SIDE_LABEL[rounds[r + 1]!].hi}।`)
          : W(`Set done. Rest ${restS} seconds.`, `सेट पूरा। ${restS} सेकंड आराम।`),
      );
    },
    [def.kind, finish, item.restSeconds, item.sets, rounds, say],
  );

  const startNextSet = useCallback(() => {
    const { round: r, set: s } = live.current;
    const lastSet = s >= item.sets;
    const nr = lastSet ? r + 1 : r;
    const ns = lastSet ? 1 : s + 1;
    if (lastSet) {
      newTracker(rounds[nr]);
      // A new side: show one rep of the guide again before counting.
      setIntroKey((k) => k + 1);
    }
    else if (tracker.current) setStart.current = countOf(def, tracker.current.snapshot());
    windows.current.push({ set: globalSet(nr, ns), side: rounds[nr] ?? null, start: performance.now(), end: 0 });
    setRound(nr);
    setSet(ns);
    setPhase("live");
    // Counting starts again from 1 in every set, so the coach must announce 1, 2, 3… again.
    coach.current.clear();
    say(lastSet ? W(`Now the ${SIDE_WORD[rounds[nr]!].en}. Begin.`, `अब ${SIDE_LABEL[rounds[nr]!].hi}। शुरू कीजिए।`) : W("Next set. Begin.", "अगला सेट। शुरू कीजिए।"));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [def, item.sets, newTracker, rounds, say]);

  // The intro (and a re-watch) shows one rep, then the guide shrinks back into its corner.
  useEffect(() => {
    setGuide("intro");
  }, [introKey]);
  useEffect(() => {
    if (guide === "pip") return;
    const id = setTimeout(() => setGuide("pip"), oneRepMs);
    return () => clearTimeout(id);
  }, [guide, introKey, oneRepMs]);

  // Rest countdown.
  useEffect(() => {
    if (phase !== "rest") return;
    if (restLeft <= 0) return startNextSet();
    const id = setTimeout(() => {
      setRestLeft((v) => v - 1);
    }, 1000);
    return () => clearTimeout(id);
  }, [phase, restLeft, say, startNextSet]);

  const onFrame = useCallback(
    (frame: PoseFrame | null) => {
      const video = camera.videoRef.current;
      if (!video || finished.current) return;
      const now = performance.now();
      let state: "good" | "fault" | "idle" = "idle";
      if (now - lightAt.current > 1000 && video.videoWidth) {
        lightAt.current = now;
        setLight(lightOf(video, (lightCanvas.current ??= document.createElement("canvas"))));
      }
      if (frame) {
        lastSeen.current = now;
        track.current.add(frame);
        recorder.current.mark(frame.image);
        // Keep a small picture of the camera every ~100 ms for the form-fix replay (the last 2 s only).
        const entry: ReplayFrame = { pose: frame, pic: null };
        pushRecent(recent.current, entry);
        if (!picturePending.current && video.videoWidth && video.videoHeight &&
          now - lastPicture.current >= PICTURE_EVERY_MS && typeof createImageBitmap === "function") {
          lastPicture.current = now;
          picturePending.current = true;
          const height = Math.max(1, Math.round(PICTURE_WIDTH / (frame.aspect || 16 / 9)));
          createImageBitmap(video, { resizeWidth: PICTURE_WIDTH, resizeHeight: height })
            .then((b) => {
              // Keep the latest replay window only; a slow snapshot must not build a backlog.
              if (finished.current || !recent.current.includes(entry)) b.close();
              else entry.pic = b;
            })
            .catch(() => {})
            .finally(() => { picturePending.current = false; });
        }
        const tr = tracker.current;
        // While a form fix is on screen the set is paused: frames are kept, but nothing is counted.
        if (tr && live.current.phase === "live" && !formFixOn.current && levelOkRef.current && guideRef.current === "pip") {
          const events = tr.update(frame);
          const inSet = () => countOf(def, tr.snapshot()) - setStart.current;
          coach.current.hear(events, now, inSet, def.faults);
          const L = live.current.lang;
          for (const e of events) {
            // Each meaning has its own sound; words only come after the rep (see VoiceCoach).
            const sound = VoiceCoach.soundFor(e);
            if (sound) playSound(sound);
            if (e.type === "rep" && e.rep.full && e.rep.side) sideDone.current[e.rep.side]++;
            if (e.type === "hold-complete" && e.hold.side) sideDone.current[e.hold.side]++;
            if (e.type === "fault") {
              // Highlight a wrong rep before the next one: full replay the first time in a set,
              // then a quick replay again only if it comes back after 8 s.
              const key = `${live.current.set}:${e.fault.id}`;
              const last = faultShown.current.get(key);
              if (!formFixOn.current && (last === undefined || now - last > 8000) && recent.current.length >= 3) {
                faultShown.current.set(key, now);
                const sides: Side[] = e.side ? [e.side] : ["left", "right"];
                const joints = [...new Set(sides.flatMap((s) => e.fault.uses?.(s) ?? []))];
                formFixOn.current = true;
                setFormFix({ rule: e.fault, joints: joints.length ? joints : focus, frames: recent.current.slice(), full: last === undefined });
                sayInSet(e.fault.cue, now);
              }
            }
            if (e.type === "placement") everPlacedRef.current ||= e.ok;
            if (e.type === "placement" && e.ok) setEverPlaced(true);
            // On screen: the same one line the voice says after a rep, never tips during it.
            let text: string | null = null;
            if (e.type === "partial") {
              const why = e.rep.faults.length ? def.faults.find((f) => f.id === e.rep.faults[0])?.cue[L] : null;
              const reason =
                why ??
                (e.cue === HOLD_CUE
                  ? L === "en" ? "hold the top a little longer" : "ऊपर थोड़ा और रुकिए"
                  : L === "en" ? "go a little further" : "थोड़ा और आगे जाइए");
              text = L === "en" ? `Not complete: ${reason}. Do that one again.` : `पूरा नहीं: ${reason}। फिर से कीजिए।`;
            } else if (e.type === "rep" && e.rep.faults.length) {
              text = def.faults.find((f) => f.id === e.rep.faults[0])?.cue[L] ?? null;
            } else if (e.type === "hold-broken") {
              text = L === "en" ? "Out of position: the timer starts again." : "स्थिति टूटी: टाइमर फिर से शुरू।";
            }
            if (text && now - (tipShownAt.current.get(text) ?? -Infinity) >= 2000) {
              tipShownAt.current.set(text, now);
              setTip({ text, at: now });
            }
          }
          const s = tr.snapshot();
          state = s.activeFaults.length ? "fault" : s.status === "active" || s.status === "holding" ? "good" : "idle";
          if (inSet() >= perSet) {
            setSnap(s);
            endSet(now);
          } else if (now - lastUi.current > 100) {
            lastUi.current = now;
            setSnap(s);
            setSeen(true);
          }
        }
      } else if (now - lastSeen.current > 1500) {
        coach.current.offer("setup", W("I can't see you. Step into the camera view.", "आप नहीं दिख रहे। कैमरे के सामने आइए।"), now);
        setSeen(false);
      }
      const cue = coach.current.take(now, live.current.voiceOn && isSpeaking());
      if (cue) sayInSet(cue.text, now);
      if (canvas.current) {
        const placed = tracker.current?.snapshot().placed ?? false;
        drawPose(canvas.current, video, frame, {
          mirror: facing === "user",
          focus,
          state,
          box: { rect: boxFor(def.position), state: placed ? "in" : everPlacedRef.current ? "out" : "wait" },
        });
      }
    },
    // `camera` is created just below; only its stable video ref is read here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [def, endSet, facing, perSet],
  );
  const camera = useCamera(onFrame);
  const focus = [...new Set(def.required("left").concat(def.required("right")))];

  // Start: camera on, recording, first set.
  useEffect(() => {
    newTracker(rounds[0]);
    windows.current = [{ set: 1, side: rounds[0] ?? null, start: performance.now(), end: 0 }];
    void camera.start(facing).then(() => {
      const stream = camera.videoRef.current?.srcObject;
      recorder.current.start(stream instanceof MediaStream ? stream : null);
    });
    say(
      rounds[0]
        ? W(`Start with the ${SIDE_WORD[rounds[0]].en}. Get into position.`, rounds[0] === "left" ? "बाएँ हिस्से से शुरू कीजिए। स्थिति में आइए।" : "दाएँ हिस्से से शुरू कीजिए। स्थिति में आइए।")
        : W("Get into position.", "अपनी स्थिति में आइए।"),
    );
    return () => {
      camera.stop();
      stopSpeaking();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The phone's Back gesture during an exercise = Stop, so what was done is saved
  // (on 23 Nov a Back gesture lost a back-extension attempt).
  const finishRef = useRef(finish);
  finishRef.current = finish;
  useEffect(() => {
    // One extra history entry per exercise. It is left in place afterwards (popping it here
    // would race with a quick re-mount); a later Back on it simply does nothing.
    if (!(history.state as { kynexRun?: boolean } | null)?.kynexRun) history.pushState({ kynexRun: true }, "");
    const onBack = () => {
      if (!(history.state as { kynexRun?: boolean } | null)?.kynexRun) void finishRef.current("stopped");
    };
    window.addEventListener("popstate", onBack);
    return () => window.removeEventListener("popstate", onBack);
  }, []);

  // Keep the screen awake (the phone locked mid-exercise on 23 Nov). The browser drops the
  // lock whenever the page is hidden, so ask again when it comes back.
  useEffect(() => {
    if (camera.status !== "running" || !("wakeLock" in navigator)) return;
    let lock: WakeLockSentinel | null = null;
    const ask = () => {
      if (document.visibilityState === "visible") navigator.wakeLock.request("screen").then((l) => (lock = l), () => {});
    };
    ask();
    document.addEventListener("visibilitychange", ask);
    return () => {
      document.removeEventListener("visibilitychange", ask);
      void lock?.release();
    };
  }, [camera.status]);

  // Phone level: upright once to start; after that, "moved" only past MOVED_DEG for a second,
  // and back to normal after it has been upright again for a moment.
  useEffect(() => {
    if (tilt.supported !== true) return;
    const L = levelRef.current;
    const now = performance.now();
    if (!L.everOk) {
      if (tilt.off <= UPRIGHT_DEG) {
        L.everOk = true;
        setLevel({ everOk: true, moved: false });
        say(W("Phone is upright.", "फ़ोन बिल्कुल सीधा रखा है।"));
      }
      return;
    }
    if (!L.moved) {
      if (tilt.off > MOVED_DEG) {
        L.badSince ??= now;
        if (now - L.badSince > 1000) {
          L.moved = true;
          L.goodSince = null;
          setLevel({ everOk: true, moved: true });
          stopSpeaking();
          say(W("Your phone has moved. Stand it upright again.", "आपका फ़ोन हिल गया है। उसे फिर से सीधा खड़ा कीजिए।"));
        }
      } else L.badSince = null;
      return;
    }
    if (tilt.off <= UPRIGHT_DEG + 2) {
      L.goodSince ??= now;
      if (now - L.goodSince > 800) {
        L.moved = false;
        L.badSince = null;
        setLevel({ everOk: true, moved: false });
        say(W("Good. Carrying on.", "बहुत बढ़िया, अब आगे जारी रखते हैं।"));
      }
    } else L.goodSince = null;
  }, [tilt, say]);

  const s = snap;
  const count = s ? Math.max(0, countOf(def, s) - setStart.current) : 0;
  const showTip = tip && performance.now() - tip.at < 3500 ? tip.text : null;
  const side = rounds[round];
  const placed = s?.placed ?? false;
  const holdLeft = Math.max(0, holdSeconds - Math.floor(s?.holdSeconds ?? 0));
  const holdFrac = Math.min(1, (s?.holdSeconds ?? 0) / holdSeconds);
  const points = keyPoints(def, lang, holdSeconds);

  return (
    <main className="fixed inset-0 z-20 flex flex-col bg-black text-white">
      {formFix && (
        <FormFix
          frames={formFix.frames}
          joints={formFix.joints}
          cue={formFix.rule.cue[lang]}
          repLabel={lang === "en" ? `Set ${set} of ${item.sets}` : `सेट ${set} / ${item.sets}`}
          mirror={facing === "user"}
          full={formFix.full}
          exerciseId={def.id}
          lang={lang}
          onDone={() => {
            formFixOn.current = false;
            setFormFix(null);
          }}
        />
      )}
      <div className="relative flex min-h-0 flex-1 flex-col">
      {/* Your camera fills the screen; the 3D guide floats over it (see GuideWindow). */}
      <div className="relative min-h-0 flex-1 overflow-hidden">
        <video ref={camera.videoRef} className={`absolute inset-0 size-full object-contain ${facing === "user" ? "-scale-x-100" : ""}`} playsInline muted aria-label="Camera preview" />
        <canvas ref={canvas} className="pointer-events-none absolute inset-0 size-full" aria-hidden />
        <div className="absolute inset-x-0 top-0 flex items-start justify-between gap-3 bg-gradient-to-b from-black/70 to-transparent p-4">
          <div className="min-w-0">
            <p className="truncate text-sm text-white/80">{def.name[lang]}</p>
            <div className="mt-1 flex flex-wrap gap-1.5">
              {side && <span className="rounded-full bg-white px-3 py-1 text-sm font-bold text-brand-900">{SIDE_LABEL[side][lang]}</span>}
              {item.sets > 1 && (
                <span className="rounded-full bg-white/15 px-3 py-1 text-sm font-semibold">{lang === "en" ? `Set ${set} of ${item.sets}` : `सेट ${set} / ${item.sets}`}</span>
              )}
              {rounds.length > 1 &&
                rounds.map((sd) => {
                  const total = perSet * item.sets;
                  const done = Math.min(total, sideDone.current[sd!]);
                  return (
                    <span key={sd} className={`rounded-full px-3 py-1 text-sm font-semibold tabular-nums ${done >= total ? "bg-good" : "bg-black/55"}`}>
                      {sd === "left" ? (lang === "en" ? "L" : "बायाँ") : lang === "en" ? "R" : "दायाँ"} {done}/{total}
                      {done >= total ? " ✓" : ""}
                    </span>
                  );
                })}
            </div>
            {!seen && <p className="mt-1 text-sm text-accent-500">{lang === "en" ? "Step into view" : "कैमरे के सामने आइए"}</p>}
            {placed && s?.status === "calibrating" && <p className="mt-1 text-sm">{lang === "en" ? "Hold still…" : "स्थिर रहिए…"}</p>}
          </div>
          <div className="text-right" aria-live="polite">
            {def.kind === "reps" ? (
              <p className="text-6xl font-extrabold tabular-nums leading-none">
                {count}
                <span className="text-2xl text-white/60"> / {perSet}</span>
              </p>
            ) : (
              // Hold timer: as big as the rep count, in its own colour, counting down with a ring that empties.
              <div className="relative size-28" role="timer" aria-label={lang === "en" ? `${holdLeft} seconds left` : `${holdLeft} सेकंड बाकी`}>
                <svg viewBox="0 0 120 120" className="absolute inset-0 size-full -rotate-90" aria-hidden>
                  <circle cx="60" cy="60" r="52" fill="rgba(11,36,51,0.6)" stroke="rgba(255,255,255,0.2)" strokeWidth="10" />
                  <circle cx="60" cy="60" r="52" fill="none" stroke="#ffc23d" strokeWidth="10" strokeLinecap="round" strokeDasharray="326.7" strokeDashoffset={326.7 * holdFrac} />
                </svg>
                <div className="absolute inset-0 grid place-items-center text-center leading-none">
                  <div>
                    <p className="text-5xl font-extrabold tabular-nums text-[#ffc23d]">{holdLeft}</p>
                    <p className="text-xs font-semibold text-white/80">{lang === "en" ? "seconds" : "सेकंड"}</p>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
        {/* One short line at a time, in a slim strip along the bottom of the camera picture. */}
        {showTip && <p role="status" className="absolute inset-x-0 bottom-0 truncate bg-accent-500/95 px-4 py-2 text-center text-base font-semibold">{showTip}</p>}
        {camera.status === "running" && phase === "live" && !level.moved && (!placed || !levelOk) && (
          <SetupChecks
            lang={lang}
            levelState={tilt.supported === false ? "none" : levelOk ? "ok" : "wait"}
            placed={placed}
            framing={framing}
            again={everPlaced}
            light={light}
            points={points.slice(1)}
          />
        )}
        {level.moved && phase === "live" && <PhoneMoved lang={lang} />}
        {camera.status === "running" && camera.diagnostics && new URLSearchParams(window.location.search).get("cameraDebug") === "1" && (
          <div className="pointer-events-none absolute left-2 top-1/3 rounded bg-black/80 p-2 text-xs tabular-nums text-white" aria-label="Camera processing diagnostics">
            <div>{camera.diagnostics.fps.toFixed(1)} FPS</div>
            <div>{camera.diagnostics.width} × {camera.diagnostics.height}</div>
            <div>{lang === "en" ? "Pose detected" : "शरीर की पहचान"}: {(camera.diagnostics.detectedRatio * 100).toFixed(0)}%</div>
            <div>{lang === "en" ? "Inference" : "मॉडल प्रोसेसिंग"}: {camera.diagnostics.inferenceMs.toFixed(1)} ms</div>
            <div>{lang === "en" ? "Processing + callback" : "कुल प्रोसेसिंग"}: {camera.diagnostics.processingMs.toFixed(1)} ms</div>
          </div>
        )}
        {camera.status === "loading" && <p className="absolute inset-0 grid place-items-center text-white/80">{lang === "en" ? "Starting camera…" : "कैमरा शुरू हो रहा है…"}</p>}
        {camera.error && (
          <div className="absolute inset-0 grid place-items-center p-6 text-center">
            <div>
              <p className="font-medium">{camera.error}</p>
              {onManual && (
                <button type="button" onClick={onManual} className="mt-3 rounded-xl bg-white px-4 py-2 font-semibold text-brand-900">
                  {lang === "en" ? "Count by tapping instead" : "इसके बजाय टैप करके गिनें"}
                </button>
              )}
            </div>
          </div>
        )}
        {phase === "rest" && (
          <div className="absolute inset-0 grid place-items-center bg-brand-900/85 text-center">
            <div>
              <p className="text-lg">{lang === "en" ? "Rest" : "आराम"}</p>
              <p className="text-7xl font-bold tabular-nums">{restLeft}</p>
              <button type="button" onClick={() => setRestLeft(0)} className="mt-4 rounded-xl bg-white/15 px-4 py-2 font-medium">
                {lang === "en" ? "Skip rest" : "आराम छोड़ें"}
              </button>
            </div>
          </div>
        )}
      </div>
      <GuideWindow exerciseId={def.id} lang={lang} mode={guide} onOpen={() => setGuide("big")} side={side} />
      </div>
      <div className="flex items-center justify-between gap-3 bg-brand-900 p-4">
        {guide !== "pip" && (
          <button type="button" onClick={() => setGuide("pip")} className="order-2 rounded-xl bg-white px-5 py-3 font-semibold text-brand-900">
            {guide === "intro" ? (lang === "en" ? "Skip ›" : "छोड़ें ›") : lang === "en" ? "Back to me ↘" : "वापस मुझ पर ↘"}
          </button>
        )}
        <button type="button" onClick={() => setVoiceOn(!voiceOn)} className="rounded-2xl bg-white/[.08] border border-white/10 px-4 py-3 text-sm font-medium">
          {voiceOn ? (lang === "en" ? "Voice on" : "आवाज़ चालू") : lang === "en" ? "Voice off" : "आवाज़ बंद"}
        </button>
        <button type="button" onClick={() => void finish("stopped")} className="rounded-xl bg-bad px-6 py-3 font-semibold">
          {lang === "en" ? "Stop" : "रोकें"}
        </button>
      </div>
    </main>
  );
}

type Corner = "tl" | "tr" | "bl" | "br";
const CORNER_CLS: Record<Corner, string> = { tl: "left-3 top-24", tr: "right-3 top-24", bl: "left-3 bottom-12", br: "right-3 bottom-12" };

/**
 * The 3D guide over the camera picture. "intro" / "big": full screen, one rep with a label.
 * "pip": a small window like the other person in a FaceTime call; drag it to any corner (it snaps),
 * tap it to watch one rep full screen again.
 */
function GuideWindow({ exerciseId, lang, mode, onOpen, side }: { exerciseId: string; lang: Lang; mode: "intro" | "pip" | "big"; onOpen: () => void; side?: Side }) {
  const [corner, setCorner] = useState<Corner>("br");
  const [drag, setDrag] = useState<{ x: number; y: number } | null>(null);
  const start = useRef<{ x: number; y: number; moved: boolean } | null>(null);
  const box = useRef<HTMLDivElement | null>(null);
  const small = mode === "pip";
  const sideWord = side ? (side === "left" ? (lang === "en" ? " · left side" : " · बायाँ") : lang === "en" ? " · right side" : " · दायाँ") : "";
  return (
    <div
      ref={box}
      className={
        small
          ? `absolute z-30 aspect-[3/4] w-[27%] max-w-[220px] touch-none select-none overflow-hidden rounded-2xl shadow-[0_8px_24px_rgba(0,0,0,.55)] ring-2 ring-white/85 md:w-[18%] ${drag ? "" : `transition-all duration-300 ${CORNER_CLS[corner]}`}`
          : "absolute inset-0 z-30 flex flex-col bg-brand-900"
      }
      style={small && drag ? { left: drag.x, top: drag.y } : undefined}
      role={small ? "button" : undefined}
      aria-label={small ? (lang === "en" ? "Watch the exercise again" : "व्यायाम फिर से देखें") : undefined}
      onPointerDown={(e) => {
        if (!small) return;
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
        start.current = { x: e.clientX, y: e.clientY, moved: false };
      }}
      onPointerMove={(e) => {
        const st = start.current;
        const el = box.current;
        const parent = el?.parentElement;
        if (!small || !st || !el || !parent) return;
        if (!st.moved && Math.hypot(e.clientX - st.x, e.clientY - st.y) < 8) return;
        st.moved = true;
        const p = parent.getBoundingClientRect();
        setDrag({ x: e.clientX - p.left - el.offsetWidth / 2, y: e.clientY - p.top - el.offsetHeight / 2 });
      }}
      onPointerUp={(e) => {
        const st = start.current;
        start.current = null;
        if (!small || !st) return;
        if (!st.moved) return onOpen();
        const p = box.current?.parentElement?.getBoundingClientRect();
        if (p) setCorner(`${e.clientY - p.top < p.height / 2 ? "t" : "b"}${e.clientX - p.left < p.width / 2 ? "l" : "r"}` as Corner);
        setDrag(null);
      }}
    >
      {!small && (
        <p className="px-4 pb-1 pt-4 text-sm font-semibold text-[#FFB15C]">
          {mode === "intro" ? (lang === "en" ? "Watch first · one rep" : "पहले देखिए · एक बार") : lang === "en" ? "How to do it · one rep" : "कैसे करें · एक बार"}
          {sideWord}
        </p>
      )}
      <ExerciseDemo exerciseId={exerciseId} lang={lang} fill compact={small} dark className={small ? "h-full !rounded-none" : "min-h-0 flex-1 !rounded-none"} />
      {small && <span aria-hidden className="pointer-events-none absolute bottom-1.5 right-1.5 grid size-6 place-items-center rounded-full bg-black/60 text-xs text-white">⤢</span>}
      {mode === "big" && (
        <span className="pointer-events-none absolute right-3 top-3 rounded-full bg-black/60 px-3 py-1 text-xs font-semibold text-white">
          {lang === "en" ? "Counting paused" : "गिनती रुकी है"}
        </span>
      )}
    </div>
  );
}

/** Average brightness of the picture, and of its edges against its middle (a window behind the person). */
function lightOf(video: HTMLVideoElement, c: HTMLCanvasElement): "ok" | "dark" | "backlit" {
  c.width = 32;
  c.height = 24;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  if (!ctx) return "ok";
  ctx.drawImage(video, 0, 0, 32, 24);
  const d = ctx.getImageData(0, 0, 32, 24).data;
  let all = 0, mid = 0, edge = 0, nMid = 0, nEdge = 0;
  for (let y = 0; y < 24; y++)
    for (let x = 0; x < 32; x++) {
      const i = (y * 32 + x) * 4;
      const l = 0.299 * d[i]! + 0.587 * d[i + 1]! + 0.114 * d[i + 2]!;
      all += l;
      if (x >= 10 && x < 22 && y >= 6 && y < 18) (mid += l), nMid++;
      else (edge += l), nEdge++;
    }
  const avg = all / (32 * 24);
  if (avg < 45) return "dark";
  if (edge / nEdge - mid / nMid > 70 && edge / nEdge > 180) return "backlit";
  return "ok";
}

/** Set-up checklist before counting: phone upright, in the box, light. Counting starts by itself. */
function SetupChecks({
  lang,
  levelState,
  placed,
  framing,
  again,
  light,
  points,
}: {
  lang: Lang;
  levelState: "ok" | "wait" | "none";
  placed: boolean;
  framing: "full" | "upper";
  again: boolean;
  light: "ok" | "dark" | "backlit" | null;
  points: string[];
}) {
  const en = lang === "en";
  const row = (ok: boolean | null, title: string, hint?: string) => (
    <li className="flex items-start gap-2.5 py-1.5">
      <span className={`mt-0.5 grid size-5 shrink-0 place-items-center rounded-full text-[11px] font-bold ${ok === null ? "bg-white/25" : ok ? "bg-good" : "border-2 border-[#ffae66]"}`} aria-hidden>
        {ok === null ? "–" : ok ? "✓" : ""}
      </span>
      <span>
        <span className="font-semibold">{title}</span>
        {hint && <span className="block text-sm text-[#ffd2a6]">{hint}</span>}
      </span>
    </li>
  );
  return (
    <div className="absolute inset-x-3 bottom-3 rounded-2xl bg-brand-900/90 p-4 shadow-lg" role="status">
      <p className="text-lg font-bold">
        {again ? (en ? "Step back into the box: counting is paused." : "बॉक्स में वापस आइए: गिनती रुकी है।") : en ? "Set up your phone" : "फ़ोन सेट कीजिए"}
      </p>
      <ul className="mt-1">
        {levelState === "none"
          ? null
          : row(levelState === "ok", en ? "Phone upright" : "फ़ोन सीधा", levelState === "ok" ? undefined : en ? "Stand it straight up, not leaning." : "फ़ोन को बिना झुकाए सीधा खड़ा कीजिए।")}
        {row(
          placed,
          framing === "upper" ? (en ? "Head to hips in the box" : "सिर से कमर तक बॉक्स में") : en ? "Whole body in the box" : "पूरा शरीर बॉक्स में",
          placed ? undefined : framing === "upper" ? (en ? "About 2 metres from the phone." : "फ़ोन से लगभग 2 मीटर दूर।") : en ? "About 3 metres from the phone." : "फ़ोन से लगभग 3 मीटर दूर।",
        )}
        {light !== null &&
          row(
            light === "ok",
            en ? "Light" : "रोशनी",
            light === "dark"
              ? en ? "A little dark. Turn on a light or face a window." : "यहाँ थोड़ी रोशनी कम है। कृपया लाइट जला लीजिए, या खिड़की की तरफ़ मुँह कर लीजिए।"
              : light === "backlit"
                ? en ? "Too bright behind you. Turn so the window is beside you." : "आपके पीछे से बहुत तेज़ रोशनी आ रही है। थोड़ा ऐसे मुड़ जाइए कि खिड़की आपके साइड में रहे।"
                : undefined,
          )}
      </ul>
      <p className="mt-1 text-xs text-white/70">{en ? "Counting starts by itself when you're set." : "सब ठीक होते ही गिनती अपने-आप शुरू होगी।"}</p>
      {points.length > 0 && (
        <>
          <p className="mt-2 text-xs font-bold uppercase tracking-wide text-[#ffc23d]">{en ? "Remember" : "याद रखिए"}</p>
          <ul className="mt-1 space-y-1 text-sm text-white/90">
            {points.map((p) => (
              <li key={p}>• {p}</li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

/** The phone tipped or slid mid-session: counting pauses until it stands upright again. */
function PhoneMoved({ lang }: { lang: Lang }) {
  const en = lang === "en";
  return (
    <div className="absolute inset-0 grid place-items-center bg-black/60 p-5" role="alert">
      <div className="w-full max-w-sm rounded-3xl bg-white p-5 text-center text-ink">
        <p className="text-xs font-bold uppercase tracking-wide text-[#b45309]">{en ? "Paused" : "रुका हुआ"}</p>
        <p className="mt-1 text-xl font-bold">{en ? "Your phone has moved" : "आपका फ़ोन हिल गया है"}</p>
        <p className="mt-1 text-sm text-ink-soft">{en ? "Stand it upright again. We'll carry on by ourselves." : "उसे फिर से सीधा खड़ा कीजिए। हम अपने-आप आगे बढ़ेंगे।"}</p>
      </div>
    </div>
  );
}

/* ================================================================ manual */

/** Counting by tapping (or a timer for holds), when the camera isn't used. */
function ManualRun({ def, item, lang, voiceOn, setVoiceOn, onFinish }: Props) {
  const rounds = roundsOf(def, item);
  const perSet = def.kind === "reps" ? (item.reps ?? def.dose.reps ?? 10) : 1;
  const holdSeconds = item.holdSeconds ?? def.dose.holdSeconds ?? 20;
  const totalSets = item.sets * rounds.length;
  const [setNo, setSetNo] = useState(1);
  const [count, setCount] = useState(0);
  const [reps, setReps] = useState(0);
  const [holds, setHolds] = useState(0);
  const [holdLeft, setHoldLeft] = useState<number | null>(null);
  const [restLeft, setRestLeft] = useState<number | null>(null);
  const started = useRef(Date.now());
  const say = (t: { en: string; hi: string } | string) => voiceOn && speak(t, lang);
  const side = rounds[Math.floor((setNo - 1) / item.sets)];

  const done = (status: "done" | "stopped", r = reps, h = holds, sets = setNo - (status === "done" ? 0 : 1)) =>
    onFinish({
      result: {
        mode: "manual",
        status,
        setsDone: Math.max(0, sets),
        repsFull: r,
        repsPartial: 0,
        holdsDone: h,
        best: null,
        quality: null,
        reps: [],
        holds: [],
        faultCounts: {},
        visibleRatio: null,
        videoOnPhone: false,
        durationSeconds: Math.round((Date.now() - started.current) / 1000),
        track: null,
      },
      video: null,
    });

  const setComplete = (r: number, h: number) => {
    if (setNo >= totalSets) {
      say(W("Well done. Exercise complete.", "बहुत बढ़िया। व्यायाम पूरा।"));
      done("done", r, h, totalSets);
      return;
    }
    say(W(`Set done. Rest ${item.restSeconds} seconds.`, `सेट पूरा। ${item.restSeconds} सेकंड आराम।`));
    setRestLeft(item.restSeconds);
  };

  useEffect(() => {
    if (restLeft === null) return;
    if (restLeft <= 0) {
      setRestLeft(null);
      setSetNo((n) => n + 1);
      setCount(0);
      say(W("Next set. Begin.", "अगला सेट। शुरू कीजिए।"));
      return;
    }
    const id = setTimeout(() => setRestLeft((v) => (v ?? 1) - 1), 1000);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [restLeft]);

  useEffect(() => {
    if (holdLeft === null) return;
    if (holdLeft <= 0) {
      setHoldLeft(null);
      setHolds((h) => h + 1);
      setComplete(reps, holds + 1);
      return;
    }
    if (holdLeft <= 3) say(String(holdLeft));
    const id = setTimeout(() => setHoldLeft((v) => (v ?? 1) - 1), 1000);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [holdLeft]);

  return (
    <main className="fixed inset-0 z-20 flex flex-col screen-dark">
      <div className="flex flex-1 flex-col items-center justify-center gap-6 p-6 text-center">
        <p className="text-white/80">{def.name[lang]}</p>
        <div className="flex flex-wrap justify-center gap-1.5">
          {side && <span className="rounded-full bg-white px-3 py-1 text-sm font-bold text-brand-900">{SIDE_LABEL[side][lang]}</span>}
          {item.sets > 1 && (
            <span className="rounded-full bg-white/15 px-3 py-1 text-sm font-semibold">
              {lang === "en" ? `Set ${((setNo - 1) % item.sets) + 1} of ${item.sets}` : `सेट ${((setNo - 1) % item.sets) + 1} / ${item.sets}`}
            </span>
          )}
        </div>
        {restLeft !== null ? (
          <div>
            <p className="text-lg">{lang === "en" ? "Rest" : "आराम"}</p>
            <p className="text-7xl font-bold tabular-nums">{restLeft}</p>
            <button type="button" onClick={() => setRestLeft(0)} className="mt-4 rounded-xl bg-white/15 px-4 py-2 font-medium">
              {lang === "en" ? "Skip rest" : "आराम छोड़ें"}
            </button>
          </div>
        ) : def.kind === "reps" ? (
          <>
            <p className="text-7xl font-bold tabular-nums">
              {count}
              <span className="text-3xl text-white/60"> / {perSet}</span>
            </p>
            <button
              type="button"
              onClick={() => {
                const c = count + 1;
                setCount(c);
                setReps((r) => r + 1);
                say(String(c));
                if (c >= perSet) setComplete(reps + 1, holds);
              }}
              className="size-44 rounded-full bg-accent-500 text-3xl font-bold shadow-lg active:scale-95"
            >
              +1
            </button>
            <p className="text-sm text-white/70">{lang === "en" ? "Tap once after each rep." : "हर रेप के बाद एक बार टैप कीजिए।"}</p>
          </>
        ) : holdLeft !== null ? (
          <p className="text-8xl font-bold tabular-nums">{holdLeft}</p>
        ) : (
          <button
            type="button"
            onClick={() => {
              setHoldLeft(holdSeconds);
              say(W(`Hold for ${holdSeconds} seconds.`, `${holdSeconds} सेकंड रोकिए।`));
            }}
            className="size-44 rounded-full bg-accent-500 text-2xl font-bold shadow-lg"
          >
            {lang === "en" ? `Start ${holdSeconds} s hold` : `${holdSeconds} सेकंड शुरू`}
          </button>
        )}
      </div>
      <div className="flex items-center justify-between gap-3 p-4">
        <button type="button" onClick={() => setVoiceOn(!voiceOn)} className="rounded-2xl bg-white/[.08] border border-white/10 px-4 py-3 text-sm font-medium">
          {voiceOn ? (lang === "en" ? "Voice on" : "आवाज़ चालू") : lang === "en" ? "Voice off" : "आवाज़ बंद"}
        </button>
        <button type="button" onClick={() => done("stopped")} className="rounded-xl bg-bad px-6 py-3 font-semibold">
          {lang === "en" ? "Stop" : "रोकें"}
        </button>
      </div>
    </main>
  );
}
