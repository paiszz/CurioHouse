/**
 * Unit tests for Milestone 2.3.4 Step 2 — LunaVault Production Composition Logic.
 *
 * Uses Node.js built-in `node:test` + `node:assert/strict` (zero new dependencies).
 */

import test from "node:test";
import assert from "node:assert/strict";

import {
  DEFAULT_SMOKE_RENDER_PROPS,
  type RenderProps,
} from "../src/contracts";
import {
  buildLunaVaultFrameViewModel,
  formatLunaVaultEpisodeCode,
} from "../src/lunavault/viewModel";

function makeLunaVaultProps(overrides?: Partial<RenderProps>): RenderProps {
  return {
    schemaVersion: 1,
    episode: {
      id: "44444444-4444-4444-8444-444444444444",
      channelSlug: "lunavault",
      episodeNumber: 42,
      styleType: "documentary_collage",
    },
    video: {
      width: 1080,
      height: 1920,
      fps: 30,
      durationSec: 6.0,
      totalFrames: 180,
    },
    audio: {
      localPath: "final_audio.mp3",
      timestampsPath: "timestamps.json",
      durationSec: 6.0,
      voiceId: "id-ID-GadisNeural",
      wordCount: 6,
    },
    storyboard: [],
    timeline: [
      {
        sceneIndex: 0,
        startSec: 0.0,
        endSec: 2.0,
        durationSec: 2.0,
        originalDurationSec: 2.0,
        timeRange: "00:00-00:02",
        location: "Ruang Arsip",
        character: "Sang Arsiparis",
        expressionOrPose: "memegang map arsip",
        camera: "Slow Zoom-In",
        highlightText: "BERKAS #042 DIBUKA",
        assets: {
          characterId: "sang_arsiparis",
          characterName: "Sang Arsiparis",
          variantId: "memegang_map_arsip",
          characterAsset: {
            assetId: "memegang_map_arsip",
            publicPath:
              "assets/lunavault/characters/sang_arsiparis/memegang_map_arsip.png",
            format: "png",
            width: 768,
            height: 1024,
            hasAlpha: true,
          },
          accessoryId: null,
          accessoryAsset: null,
          usedCharacterFallback: false,
          usedVariantFallback: false,
          fallbackReasons: [],
        },
      },
      {
        sceneIndex: 1,
        startSec: 2.0,
        endSec: 4.0,
        durationSec: 2.0,
        originalDurationSec: 2.0,
        timeRange: "00:02-00:04",
        location: "Papan Bukti",
        character: "Sang Arsiparis",
        expressionOrPose: "menunjuk papan bukti",
        camera: "Pan Right",
        highlightText: "PETA HILANG 40 TAHUN",
        assets: {
          characterId: "sang_arsiparis",
          characterName: "Sang Arsiparis",
          variantId: "menunjuk_papan_bukti",
          characterAsset: {
            assetId: "menunjuk_papan_bukti",
            publicPath:
              "assets/lunavault/characters/sang_arsiparis/menunjuk_papan_bukti.png",
            format: "png",
            width: 768,
            height: 1024,
            hasAlpha: true,
          },
          accessoryId: null,
          accessoryAsset: null,
          usedCharacterFallback: false,
          usedVariantFallback: false,
          fallbackReasons: [],
        },
      },
      {
        sceneIndex: 2,
        startSec: 4.0,
        endSec: 6.0,
        durationSec: 2.0,
        originalDurationSec: 2.0,
        timeRange: "00:04-00:06",
        location: "Penutup",
        character: "Sang Arsiparis",
        expressionOrPose: "telunjuk di bibir",
        camera: "Close-Up",
        highlightText: "KEBETULAN ATAU SENGAJA?",
        assets: {
          characterId: "sang_arsiparis",
          characterName: "Sang Arsiparis",
          variantId: "telunjuk_di_bibir",
          characterAsset: {
            assetId: "telunjuk_di_bibir",
            publicPath:
              "assets/lunavault/characters/sang_arsiparis/telunjuk_di_bibir.png",
            format: "png",
            width: 768,
            height: 1024,
            hasAlpha: true,
          },
          accessoryId: null,
          accessoryAsset: null,
          usedCharacterFallback: false,
          usedVariantFallback: false,
          fallbackReasons: [],
        },
      },
    ],
    words: [
      { word: "Berkas", offsetTicks: 0, durationTicks: 4_000_000, startSec: 0.2, endSec: 0.6, durationSec: 0.4 },
      { word: "nomor", offsetTicks: 0, durationTicks: 4_000_000, startSec: 0.65, endSec: 1.0, durationSec: 0.35 },
      { word: "42", offsetTicks: 0, durationTicks: 4_000_000, startSec: 1.05, endSec: 1.5, durationSec: 0.45 },
      // 1.5s silence gap between 1.5 and 3.0
      { word: "sengaja", offsetTicks: 0, durationTicks: 5_000_000, startSec: 3.0, endSec: 3.5, durationSec: 0.5 },
      { word: "disembunyikan", offsetTicks: 0, durationTicks: 5_000_000, startSec: 3.55, endSec: 4.1, durationSec: 0.55 },
      { word: "arsip.", offsetTicks: 0, durationTicks: 5_000_000, startSec: 4.15, endSec: 4.7, durationSec: 0.55 },
    ],
    assets: {
      stagingSubdir: "assets",
      elements: {
        archive_board: {
          assetId: "archive_board",
          publicPath: "assets/lunavault/textures/archive_board.svg",
          format: "svg",
          width: 1080,
          height: 1920,
          hasAlpha: false,
          kind: "texture",
        },
        newspaper_clipping: {
          assetId: "newspaper_clipping",
          publicPath: "assets/lunavault/collage/newspaper_clipping.svg",
          format: "svg",
          width: 1080,
          height: 720,
          hasAlpha: false,
          kind: "collage",
        },
        sepia_map: {
          assetId: "sepia_map",
          publicPath: "assets/lunavault/collage/sepia_map.svg",
          format: "svg",
          width: 1080,
          height: 720,
          hasAlpha: false,
          kind: "collage",
        },
        rahasia: {
          assetId: "rahasia",
          publicPath: "assets/lunavault/stamps/rahasia.svg",
          format: "svg",
          width: 640,
          height: 240,
          hasAlpha: false,
          kind: "stamp",
        },
        redacted: {
          assetId: "redacted",
          publicPath: "assets/lunavault/stamps/redacted.svg",
          format: "svg",
          width: 640,
          height: 160,
          hasAlpha: false,
          kind: "stamp",
        },
      },
    },
    ...overrides,
  };
}

test("lunavault: DEFAULT_SMOKE_RENDER_PROPS (no assets, empty timeline) does not crash", () => {
  const vm = buildLunaVaultFrameViewModel(DEFAULT_SMOKE_RENDER_PROPS, 0, 30);
  assert.equal(vm.episodeCode, "LUNAVAULT // BERKAS #000");
  assert.equal(vm.audioFileName, null);
  assert.equal(vm.timelineState.scene, null);
  assert.equal(vm.archivist.publicPath, null);
  assert.equal(vm.elements.archiveBoardPath, null);
  assert.equal(vm.subtitleState.line, null);
  assert.equal(vm.totalFrames, 90);
});

test("lunavault: episode header code and totalFrames come dynamically from props", () => {
  const props = makeLunaVaultProps();
  const vm = buildLunaVaultFrameViewModel(props, 15, 30);
  assert.equal(vm.episodeCode, "LUNAVAULT // BERKAS #042");
  assert.equal(vm.totalFrames, 180);
  assert.equal(vm.audioFileName, "final_audio.mp3");
  assert.equal(formatLunaVaultEpisodeCode(7), "LUNAVAULT // BERKAS #007");
  assert.equal(formatLunaVaultEpisodeCode(123), "LUNAVAULT // BERKAS #123");
});

test("lunavault: Sang Arsiparis pose switches strictly per scene timeline and collage varies", () => {
  const props = makeLunaVaultProps();

  // Frame 59 (t=1.967s) -> still Scene 0 (must NOT show Scene 1 pose early)
  const vm0 = buildLunaVaultFrameViewModel(props, 59, 30);
  assert.equal(vm0.timelineState.sceneIndex, 0);
  assert.equal(vm0.archivist.variantId, "memegang_map_arsip");
  assert.equal(
    vm0.archivist.publicPath,
    "assets/lunavault/characters/sang_arsiparis/memegang_map_arsip.png"
  );
  assert.equal(vm0.collageVariant.variantIndex, 0);
  assert.equal(vm0.cameraTransform.preset, "slow_zoom_in");

  // Frame 60 (t=2.0s) -> Scene 1
  const vm1 = buildLunaVaultFrameViewModel(props, 60, 30);
  assert.equal(vm1.timelineState.sceneIndex, 1);
  assert.equal(vm1.archivist.variantId, "menunjuk_papan_bukti");
  assert.equal(vm1.collageVariant.variantIndex, 1);
  assert.equal(vm1.cameraTransform.preset, "pan_right");

  // Frame 120 (t=4.0s) -> Scene 2
  const vm2 = buildLunaVaultFrameViewModel(props, 120, 30);
  assert.equal(vm2.timelineState.sceneIndex, 2);
  assert.equal(vm2.archivist.variantId, "telunjuk_di_bibir");
  assert.equal(vm2.collageVariant.variantIndex, 2);
  assert.equal(vm2.cameraTransform.preset, "close_up");
});

test("lunavault: subtitles sync to timestamps and stay hidden during silence gaps", () => {
  const props = makeLunaVaultProps();

  // Frame 0 (t=0.0s, before first word at 0.2s) -> hidden
  const before = buildLunaVaultFrameViewModel(props, 0, 30);
  assert.equal(before.subtitleState.line, null);
  assert.equal(before.subtitleState.isBeforeFirst, true);

  // Frame 24 (t=0.8s, inside word "nomor" 0.65..1.0)
  const active = buildLunaVaultFrameViewModel(props, 24, 30);
  assert.equal(active.subtitleState.line?.text, "Berkas nomor 42");
  assert.equal(active.subtitleState.activeWord?.word, "nomor");
  assert.equal(active.subtitleState.activeWordIndexInLine, 1);

  // Frame 66 (t=2.2s, inside 1.5s..3.0s silence gap) -> hidden, never shows wrong word
  const gap = buildLunaVaultFrameViewModel(props, 66, 30);
  assert.equal(gap.subtitleState.line, null);
  assert.equal(gap.subtitleState.activeWord, null);
  assert.equal(gap.subtitleState.isInGap, true);
});

test("lunavault: invalid asset public paths and invalid audio paths are blocked safely", () => {
  const props = makeLunaVaultProps({
    audio: {
      localPath: "https://evil.example/audio.mp3",
      timestampsPath: "timestamps.json",
      durationSec: 6.0,
      voiceId: "id-ID-GadisNeural",
      wordCount: 0,
    },
    assets: {
      stagingSubdir: "assets",
      elements: {
        archive_board: {
          assetId: "archive_board",
          publicPath: "../escape/archive_board.svg",
          format: "svg",
          width: 1080,
          height: 1920,
          hasAlpha: false,
        },
        newspaper_clipping: {
          assetId: "newspaper_clipping",
          publicPath: "file:///C:/secret.svg",
          format: "svg",
          width: 1080,
          height: 720,
          hasAlpha: false,
        },
        sepia_map: {
          assetId: "sepia_map",
          publicPath: "assets/lunavault/collage/sepia_map.svg?token=abc",
          format: "svg",
          width: 1080,
          height: 720,
          hasAlpha: false,
        },
      },
    },
  });

  // Also inject unsafe character publicPath in scene 0
  props.timeline[0].assets!.characterAsset.publicPath = "C:\\evil\\arsiparis.png";

  const vm = buildLunaVaultFrameViewModel(props, 10, 30);
  assert.equal(vm.audioFileName, null);
  assert.equal(vm.elements.archiveBoardPath, null);
  assert.equal(vm.elements.newspaperClippingPath, null);
  assert.equal(vm.elements.sepiaMapPath, null);
  assert.equal(vm.elements.rahasiaStampPath, null);
  assert.equal(vm.elements.redactedBarPath, null);
  assert.equal(vm.archivist.publicPath, null);
});

test("lunavault: MINOR-1 regression guard — sepiaMap in variant 1 clears ArchiveHeader under Close-Up zoom", () => {
  const props = makeLunaVaultProps();
  // Scene 1 uses COLLAGE_VARIANTS[1]; force Close-Up camera at end of scene (max 1.12x scale, -2.0% translateY)
  props.timeline[1].camera = "Close-Up";
  const vmEnd = buildLunaVaultFrameViewModel(props, 119, 30);

  assert.equal(vmEnd.collageVariant.variantIndex, 1);
  assert.equal(vmEnd.cameraTransform.preset, "close_up");

  const { sepiaMap } = vmEnd.collageVariant;
  const scale = vmEnd.cameraTransform.scale;
  const translateYPx = (vmEnd.cameraTransform.translateYPct / 100) * 1920;
  const rotationLiftPx =
    (sepiaMap.width / 2) * Math.sin((Math.abs(sepiaMap.rotateDeg) * Math.PI) / 180);
  const worstCaseLocalTop = sepiaMap.top - 6 - rotationLiftPx;
  const screenTopY = 960 + scale * (worstCaseLocalTop - 960) + translateYPx;

  // ArchiveHeader bottom edge sits around y=175px; require clean breathing room (>= 185px)
  assert.ok(
    screenTopY >= 185,
    `Expected sepiaMap screenTopY >= 185px under Close-Up, got ${screenTopY.toFixed(1)}px`
  );
});
