import assert from "node:assert/strict";
import test from "node:test";
import type { RenderWordTimestamp } from "../src/contracts";
import { PROTOTYPE_SUBTITLE_LAYOUT } from "../src/distriklol/prototype/KikoPrototypeComposition";
import { evaluateMultiCharFrame } from "../src/distriklol/prototype/multiCharStaging";
import type { VisemeId } from "../src/distriklol/prototype/types";
import {
  EP9002_INC12_AUDIO_START_SEC,
  EP9002_INC12_WINDOW_DURATION_SEC,
  EP9002_INC1_SPEAKER_TIMELINE,
  offsetSpeakerTimelineToWindow,
  offsetWordTimestampsToWindow,
} from "../src/distriklol/prototype/visemeMapper";

const EP9002_WINDOW_SOURCE_WORDS: readonly RenderWordTimestamp[] = [
  { word: "Stop", offsetTicks: 111032500, durationTicks: 6365830, startSec: 11.1032, endSec: 11.7398, durationSec: 0.6366 },
  { word: "Sebelum", offsetTicks: 125231660, durationTicks: 3240410, startSec: 12.5232, endSec: 12.8472, durationSec: 0.324 },
  { word: "portal", offsetTicks: 128472080, durationTicks: 2662080, startSec: 12.8472, endSec: 13.1134, durationSec: 0.2662 },
  { word: "dibuka", offsetTicks: 131134160, durationTicks: 5787080, startSec: 13.1134, endSec: 13.6921, durationSec: 0.5787 },
  { word: "sebutkan", offsetTicks: 139236250, durationTicks: 4282080, startSec: 13.9236, endSec: 14.3518, durationSec: 0.4282 },
  { word: "alasan", offsetTicks: 143518330, durationTicks: 3356660, startSec: 14.3518, endSec: 14.6875, durationSec: 0.3357 },
  { word: "lo", offsetTicks: 146875000, durationTicks: 925830, startSec: 14.6875, endSec: 14.7801, durationSec: 0.0926 },
  { word: "hidup", offsetTicks: 147800830, durationTicks: 2893330, startSec: 14.7801, endSec: 15.0694, durationSec: 0.2893 },
  { word: "di", offsetTicks: 150694580, durationTicks: 810000, startSec: 15.0695, endSec: 15.1505, durationSec: 0.081 },
  { word: "dunia", offsetTicks: 151504580, durationTicks: 2199160, startSec: 15.1505, endSec: 15.3704, durationSec: 0.2199 },
  { word: "ini", offsetTicks: 153703750, durationTicks: 3935000, startSec: 15.3704, endSec: 15.7639, durationSec: 0.3935 },
  { word: "Kiko", offsetTicks: 165652910, durationTicks: 3240410, startSec: 16.5653, endSec: 16.8893, durationSec: 0.324 },
  { word: "keringat", offsetTicks: 168893330, durationTicks: 3356660, startSec: 16.8893, endSec: 17.225, durationSec: 0.3357 },
  { word: "dingin", offsetTicks: 172250000, durationTicks: 5092500, startSec: 17.225, endSec: 17.7342, durationSec: 0.5092 },
  { word: "Saya", offsetTicks: 185106660, durationTicks: 3356250, startSec: 18.5107, endSec: 18.8463, durationSec: 0.3356 },
  { word: "cuma", offsetTicks: 188462910, durationTicks: 2083330, startSec: 18.8463, endSec: 19.0546, durationSec: 0.2083 },
  { word: "mau", offsetTicks: 190546250, durationTicks: 1388750, startSec: 19.0546, endSec: 19.1935, durationSec: 0.1389 },
  { word: "beli", offsetTicks: 191935000, durationTicks: 1504580, startSec: 19.1935, endSec: 19.344, durationSec: 0.1505 },
  { word: "galon", offsetTicks: 193440000, durationTicks: 4861250, startSec: 19.344, endSec: 19.8301, durationSec: 0.4861 },
  { word: "Pak", offsetTicks: 200615830, durationTicks: 4166660, startSec: 20.0616, endSec: 20.4782, durationSec: 0.4167 },
  { word: "Pak", offsetTicks: 213694580, durationTicks: 2662080, startSec: 21.3695, endSec: 21.6357, durationSec: 0.2662 },
  { word: "Kumis", offsetTicks: 216356660, durationTicks: 3009160, startSec: 21.6357, endSec: 21.9366, durationSec: 0.3009 },
  { word: "geleng-geleng", offsetTicks: 219365830, durationTicks: 6828750, startSec: 21.9366, endSec: 22.6195, durationSec: 0.6829 },
  { word: "Galon", offsetTicks: 233940000, durationTicks: 3125000, startSec: 23.394, endSec: 23.7065, durationSec: 0.3125 },
  { word: "bisa", offsetTicks: 237065000, durationTicks: 2083330, startSec: 23.7065, endSec: 23.9148, durationSec: 0.2083 },
  { word: "diisi", offsetTicks: 239148330, durationTicks: 2661660, startSec: 23.9148, endSec: 24.181, durationSec: 0.2662 },
  { word: "ulang", offsetTicks: 241810000, durationTicks: 4282500, startSec: 24.181, endSec: 24.6092, durationSec: 0.4283 },
];

const REL_WORDS = offsetWordTimestampsToWindow(
  EP9002_WINDOW_SOURCE_WORDS,
  EP9002_INC12_AUDIO_START_SEC,
  EP9002_INC12_WINDOW_DURATION_SEC
);
const REL_TIMELINE = offsetSpeakerTimelineToWindow(
  EP9002_INC1_SPEAKER_TIMELINE,
  EP9002_INC12_AUDIO_START_SEC,
  EP9002_INC12_WINDOW_DURATION_SEC
);

test("multi-char speaker gating across all 411 frames: Pak Kumis, Kiko, Bara, and Narator never leak", () => {
  const kikoVisemes = new Set<VisemeId>();
  const pkVisemes = new Set<VisemeId>();
  let kikoSpeakFrames = 0;
  let pkSpeakFrames = 0;

  for (let f = 0; f < 411; f += 1) {
    const t = f / 30;
    const s = evaluateMultiCharFrame({
      frame: f,
      fps: 30,
      relativeWords: REL_WORDS,
      relativeSpeakerTimeline: REL_TIMELINE,
    });

    kikoVisemes.add(s.kiko.face.viseme);
    pkVisemes.add(s.pakKumis.face.viseme);

    // 1. Bara NEVER speaks (zero dialogue in 11.00–24.70s)
    assert.equal(s.bara.isSpeaking, false);
    assert.equal(s.bara.face.viseme, "REST");

    // 2. Kiko speaks ONLY during 7.5107–9.4782s (source 18.5107–20.4782s)
    const inKikoWindow = t >= 7.5107 - 1e-4 && t <= 9.4782 + 1e-4;
    if (!inKikoWindow) {
      assert.equal(s.kiko.isSpeaking, false, `Kiko spoke outside window at frame ${f}`);
      assert.equal(s.kiko.face.viseme, "REST");
    } else if (s.kiko.isSpeaking) {
      kikoSpeakFrames += 1;
    }

    // 3. Pak Kumis speaks ONLY during 0.1032–4.7639s and 12.3940–13.6092s
    const inPkWindow =
      (t >= 0.1032 - 1e-4 && t <= 4.7639 + 1e-4) ||
      (t >= 12.394 - 1e-4 && t <= 13.61 + 1e-4);
    if (!inPkWindow) {
      assert.equal(s.pakKumis.isSpeaking, false, `Pak Kumis spoke outside window at frame ${f}`);
      assert.equal(s.pakKumis.face.viseme, "REST");
    } else if (s.pakKumis.isSpeaking) {
      pkSpeakFrames += 1;
    }

    // 4. Never two characters speaking simultaneously
    assert.ok(!(s.kiko.isSpeaking && s.pakKumis.isSpeaking));

    // 5. During narrator windows (5.565–6.734s & 10.370–11.620s), ALL 3 characters stay REST
    const inNarrator =
      (t >= 5.5653 && t <= 6.7342) || (t >= 10.3695 && t <= 11.6195);
    if (inNarrator) {
      assert.equal(s.kiko.face.viseme, "REST");
      assert.equal(s.pakKumis.face.viseme, "REST");
      assert.equal(s.bara.face.viseme, "REST");
    }
  }

  assert.ok(kikoSpeakFrames >= 40, `Expected Kiko active frames >= 40, got ${kikoSpeakFrames}`);
  assert.ok(pkSpeakFrames >= 120, `Expected Pak Kumis active frames >= 120, got ${pkSpeakFrames}`);
  assert.ok(kikoVisemes.size >= 6, `Expected Kiko >= 6 visemes, got ${kikoVisemes.size}`);
  assert.ok(pkVisemes.size >= 6, `Expected Pak Kumis >= 6 visemes, got ${pkVisemes.size}`);
});

test("multi-char staging maintains depth hierarchy, horizontal separation, props clearance, and non-static reactions", () => {
  const baraXValues = new Set<number>();
  const baraExpressions = new Set<string>();
  const pkExpressions = new Set<string>();
  let pkHeadShakePeak = 0;

  for (let f = 0; f < 411; f += 1) {
    const s = evaluateMultiCharFrame({
      frame: f,
      fps: 30,
      relativeWords: REL_WORDS,
      relativeSpeakerTimeline: REL_TIMELINE,
    });

    // Depth hierarchy: Foreground Kiko > Midground Pak Kumis > Background Bara
    assert.ok(s.kiko.placement.zIndex > s.pakKumis.placement.zIndex);
    assert.ok(s.pakKumis.placement.zIndex > s.bara.placement.zIndex);
    assert.ok(s.kiko.placement.scale > s.pakKumis.placement.scale);
    assert.ok(s.pakKumis.placement.scale > s.bara.placement.scale);
    assert.ok(s.bara.placement.bottomPx > s.pakKumis.placement.bottomPx);
    assert.ok(s.pakKumis.placement.bottomPx > s.kiko.placement.bottomPx);

    // Non-overlapping horizontal staging across all frames (galon | Kiko | Bara gap | Pak Kumis)
    assert.ok(s.gallon.centerX < s.kiko.placement.centerX - 150);
    assert.ok(s.kiko.placement.centerX < s.bara.placement.centerX - 200);
    assert.ok(s.bara.placement.centerX < s.pakKumis.placement.centerX - 160);

    // All actors & gallon stay cleanly above the subtitle zone (bottomPx > 450 + 130)
    assert.ok(s.kiko.placement.bottomPx > PROTOTYPE_SUBTITLE_LAYOUT.bottomPx + 130);
    assert.ok(s.gallon.bottomPx > PROTOTYPE_SUBTITLE_LAYOUT.bottomPx + 130);
    assert.equal(s.pakKumis.holdClipboard, true);

    baraXValues.add(Math.round(s.bara.placement.centerX));
    baraExpressions.add(s.bara.face.expression);
    pkExpressions.add(s.pakKumis.face.expression);
    if (f >= 310 && f <= 350) {
      pkHeadShakePeak = Math.max(pkHeadShakePeak, Math.abs(s.pakKumis.pose.headTiltDeg));
    }
  }

  // Bara strolls in smoothly and changes expressions/reactions
  assert.ok(baraXValues.size >= 10);
  assert.ok(baraExpressions.size >= 3);
  assert.ok(pkExpressions.size >= 3);
  // Pak Kumis visibly shakes head during "Pak Kumis geleng-geleng" (frames 311–349)
  assert.ok(pkHeadShakePeak >= 5.0, `Expected head shake >= 5 deg, got ${pkHeadShakePeak}`);
});

test("multi-char evaluation is 100% deterministic and subtitle remains centered at X = 540px", () => {
  const a = evaluateMultiCharFrame({
    frame: 245,
    fps: 30,
    relativeWords: REL_WORDS,
    relativeSpeakerTimeline: REL_TIMELINE,
  });
  const b = evaluateMultiCharFrame({
    frame: 245,
    fps: 30,
    relativeWords: REL_WORDS,
    relativeSpeakerTimeline: REL_TIMELINE,
  });
  assert.deepEqual(a, b);
  assert.equal(PROTOTYPE_SUBTITLE_LAYOUT.centerXPx, 540);
});
