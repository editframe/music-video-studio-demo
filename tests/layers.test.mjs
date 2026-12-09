import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { LoroDoc } from "loro-crdt";
import {
  buildComposition,
  collectCompositionAssets,
} from "../src/composition.mjs";
import { greenhouseProject } from "../src/greenhouse.mjs";
import {
  layerBox,
  lyricLayerId,
  readLayer,
  updateLayer,
  visibleLayersAt,
} from "../src/layers.mjs";
import {
  importRoomUpdate,
  readRoomState,
  writeRoomState,
} from "../src/room-document.mjs";
import { art, createProject } from "../src/studio.mjs";
import { tracks } from "../src/tracks.mjs";

function fixture() {
  const track = tracks[0];
  return {
    track,
    project: createProject(track),
    assets: {
      ...art,
      [track.audioAssetId]: {
        src: "/media/" + track.audioAssetId,
        kind: "audio",
        name: track.title,
      },
    },
  };
}

test("timed overlays and individual lyric styling feed the same composition and media dependency list", () => {
  const { project, assets } = fixture();
  const first = project.lyrics.find(
    (cue) =>
      cue.startMs >= project.range.startMs && cue.startMs < project.range.endMs,
  );
  project.layers = {
    title: { startMs: 500, endMs: 2500, position: "center" },
    waveform: { startMs: 2000, endMs: 8000, enabled: true },
    ["lyric:" + first.id]: { position: "top", color: "#84edff" },
  };
  const result = buildComposition(project, (id) => assets[id]);
  assert.match(
    result.html,
    /data-studio-layers="title"[^>]+--studio-layer-in:0\.5s;--studio-layer-length:2s/,
  );
  assert.match(
    result.html,
    /data-studio-layers="waveform"[^>]+--studio-layer-in:2s;--studio-layer-length:6s/,
  );
  assert.match(
    result.html,
    /data-studio-layers="lyric:[^"]+"[^>]+color:#84edff/,
  );
  assert.deepEqual(
    collectCompositionAssets(project),
    collectCompositionAssets({ ...project, layers: undefined }),
  );
});

test("layer timing follows the sequence while cue edits keep source timestamps", () => {
  const { project } = fixture();
  const index = project.lyrics.findIndex(
    (cue) =>
      cue.startMs >= project.range.startMs && cue.startMs < project.range.endMs,
  );
  const id = lyricLayerId(project.lyrics[index], index);
  let edited = updateLayer(project, "title", { startMs: 500, endMs: 2500 });
  edited = updateLayer(edited, id, {
    startMs: 2000,
    endMs: 3500,
    position: "top",
  });
  assert.equal(edited.lyrics[index].startMs, edited.range.startMs + 2000);
  assert.equal(edited.lyrics[index].endMs, edited.range.startMs + 3500);
  assert.deepEqual(edited.layers[id], { position: "top" });
  assert.deepEqual(
    visibleLayersAt(edited, 499).map(({ id }) => id),
    [],
  );
  assert.deepEqual(
    visibleLayersAt(edited, 2300).map(({ id }) => id),
    ["title", id],
  );
  assert.deepEqual(
    visibleLayersAt(edited, 2500).map(({ id }) => id),
    [id],
  );
  edited = updateLayer(edited, id, { position: undefined });
  assert.equal(edited.layers[id], undefined);
  assert.equal(readLayer(edited, id).position, edited.look.lyricPosition);
  edited = updateLayer(edited, id, { enabled: true });
  assert.equal(
    readLayer({ ...edited, look: { ...edited.look, lyrics: "hidden" } }, id)
      .enabled,
    false,
  );
});

test("sparse overlays converge field by field on an existing room snapshot", () => {
  const seed = new LoroDoc();
  writeRoomState(seed, fixture());
  const original = seed.export({ mode: "snapshot" });
  const left = new LoroDoc();
  const right = new LoroDoc();
  importRoomUpdate(left, original);
  importRoomUpdate(right, original);
  assert.equal(readRoomState(left).project.layers, undefined);
  const edits = [
    [left, { title: { x: 0.35, startMs: 1500 } }],
    [right, { title: { color: "#84edff", position: "bottom" } }],
  ].map(([doc, layers]) => {
    const previous = readRoomState(doc);
    const before = doc.version();
    writeRoomState(
      doc,
      { ...previous, project: { ...previous.project, layers } },
      previous,
    );
    return doc.export({ mode: "update", from: before });
  });
  importRoomUpdate(left, edits[1]);
  importRoomUpdate(right, edits[0]);
  assert.deepEqual(readRoomState(left).project.layers, {
    title: { x: 0.35, startMs: 1500, color: "#84edff", position: "bottom" },
  });
  assert.deepEqual(readRoomState(right), readRoomState(left));
});

test("layerBox expands height for wrapped multi-line portrait captions", () => {
  const cueId = lyricLayerId(greenhouseProject.lyrics[0], 0);
  const portraitLayer = readLayer(greenhouseProject, cueId);
  const portraitBox = layerBox(greenhouseProject, portraitLayer);

  const shortProject = {
    ...greenhouseProject,
    lyrics: [{ ...greenhouseProject.lyrics[0], text: "DAWN" }],
  };
  const singleLineBox = layerBox(shortProject, readLayer(shortProject, cueId));

  assert.ok(
    portraitBox.height > singleLineBox.height * 1.8,
    `Expected wrapped portrait lyric box (${portraitBox.height}) to be ~2x single-line height (${singleLineBox.height})`,
  );

  const landscapeProject = { ...greenhouseProject, format: "landscape" };
  const landscapeLayer = readLayer(landscapeProject, cueId);
  const landscapeBox = layerBox(landscapeProject, landscapeLayer);
  const landscapeShort = {
    ...landscapeProject,
    lyrics: [{ ...greenhouseProject.lyrics[0], text: "DAWN" }],
  };
  assert.equal(
    landscapeBox.height,
    layerBox(landscapeShort, readLayer(landscapeShort, cueId)).height,
  );
});

test("demo-facing UI copy stays free of model names, collaboration library names, benchmark jargon, and env var names", async () => {
  const forbidden = /\b(Hook criteria|EDITFRAME_API_KEY|too large for the demo|Veo|Lyria|Imagen|Whisper|Yjs)\b/i;
  const uiFiles = [
    "src/view.mjs",
    "src/advanced-view.mjs",
    "src/scratch-view.mjs",
    "src/app.mjs",
    "src/router.mjs",
    "src/transcription.mjs",
    "src/studio.mjs",
    "src/assistant-edits.mjs",
    "src/generation-takes.mjs",
  ];
  for (const rel of uiFiles) {
    const content = await readFile(new URL("../" + rel, import.meta.url), "utf8");
    assert.doesNotMatch(content, forbidden, `${rel} contains forbidden demo copy`);
    assert.doesNotMatch(
      content,
      /\b(Gemini|Loro|CRDT)\b/,
      `${rel} contains provider or CRDT library name`,
    );
  }
  const serverDir = new URL("../server/", import.meta.url);
  for (const name of await readdir(serverDir)) {
    if (!name.endsWith(".mjs")) continue;
    const raw = await readFile(join(serverDir.pathname, name), "utf8");
    // Strip comments, import lines, upstream model slug constants, process.env lookups, and internal identifiers
    const cleaned = raw
      .replace(/\/\/.*$/gm, "")
      .replace(/^import\s+.*$/gm, "")
      .replace(/^const DEFAULT_[A-Z_]+_MODEL\s*=.*$/gm, "")
      .replace(/^const GEMINI_HOST\s*=.*$/gm, "")
      .replace(/process\.env\.[A-Z0-9_]+/g, "")
      .replace(/\b(LoroDoc|postGemini|GEMINI_HOST)\b/g, "");
    assert.doesNotMatch(cleaned, forbidden, `server/${name} contains forbidden user-facing copy`);
    assert.doesNotMatch(
      cleaned,
      /\b(Gemini|Loro|CRDT)\b/,
      `server/${name} contains provider or CRDT library name in copy`,
    );
  }
});
