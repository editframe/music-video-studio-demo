import test from "node:test";
import assert from "node:assert/strict";
import { stat } from "node:fs/promises";
import {
  greenhouseAssets,
  greenhouseProject,
  greenhouseTrack,
} from "../src/greenhouse.mjs";
import { readSelection } from "../src/selection.mjs";
import {
  appendVisualShot,
  applyTreatment,
  changeRange,
  createProject,
  duplicateShot,
  editCueTiming,
  insertShotAt,
  insertShotAtSeam,
  moveCut,
  moveShot,
  removeShot,
  slideMixRange,
  splitShot,
} from "../src/studio.mjs";
import { inspector, timeline } from "../src/view.mjs";

const track = {
  id: "test-mix",
  title: "Test Mix",
  audioAssetId: "mix.mp3",
  durationMs: 72000,
  range: { startMs: 48000, endMs: 60000 },
  lyrics: [],
};

test("bundled scenes paint their filmstrips and selected poster before any video decoding", async () => {
  const project = greenhouseProject;
  const shot = project.shots[2];
  const target = readSelection(project, { kind: "scene", id: shot.id });
  const properties = inspector("properties", project, target, greenhouseAssets);
  const lane = timeline(
    project,
    greenhouseTrack,
    target,
    greenhouseAssets,
    0,
    1,
  );
  for (const { assetId } of project.shots) {
    const { filmstripSrc, posterSrc } = greenhouseAssets[assetId];
    for (const src of [filmstripSrc, posterSrc]) {
      assert.equal(typeof src, "string");
      assert.ok(
        (await stat(new URL("../public" + src, import.meta.url))).size > 0,
      );
    }
    assert.ok(
      lane.includes(`--scene-thumbnail:url(&quot;${filmstripSrc}&quot;)`),
    );
  }
  assert.ok(
    properties.includes(
      `data-asset-id="${shot.assetId}" alt="" src="${greenhouseAssets[shot.assetId].posterSrc}"`,
    ),
  );
});

test("an imported range stays inside the recording and keeps shots contiguous", () => {
  const project = changeRange(
    createProject(track),
    { startMs: 65000, endMs: 85000 },
    track.durationMs,
  );
  assert.deepEqual(project.range, { startMs: 65000, endMs: 72000 });
  assert.equal(project.shots[0].startMs, 65000);
  assert.equal(project.shots.at(-1).endMs, 72000);
  assert.ok(
    project.shots.every(
      (shot, i) => i === 0 || shot.startMs === project.shots[i - 1].endMs,
    ),
  );
});

test("splitting, cutting and reordering preserve output span and source continuity", () => {
  const project = createProject(track);
  const split = splitShot(project, project.shots[0].id, 50000);
  assert.equal(split.shots.length, 4);
  assert.equal(split.shots[1].sourceStartMs, 2000);
  const trimmed = moveCut(split, split.shots[0].id, 51000);
  assert.equal(trimmed.shots[0].endMs, 51000);
  assert.equal(trimmed.shots[1].startMs, 51000);
  assert.equal(trimmed.shots[1].sourceStartMs, 3000);
  const reordered = moveShot(trimmed, trimmed.shots[1].id, 1);
  assert.equal(reordered.shots[2].id, trimmed.shots[1].id);
  assert.equal(reordered.shots.at(-1).endMs, project.range.endMs);
});

test("dragging a scene across multiple clips preserves the intervening order and trims to available footage", () => {
  const project = createProject(track);
  const [first, second, third] = project.shots;
  const reordered = moveShot(project, first.id, 2);
  assert.deepEqual(
    reordered.shots.map(({ id }) => id),
    [second.id, third.id, first.id],
  );
  assert.equal(reordered.shots[0].startMs, project.range.startMs);
  assert.equal(reordered.shots.at(-1).endMs, project.range.endMs);
  const cut = moveCut(project, first.id, 55000, {
    [first.assetId]: { kind: "video", durationMs: 4500 },
  });
  assert.equal(cut.shots[0].endMs, 52500);
  assert.equal(cut.shots[1].sourceStartMs, 500);
});

test("moving and trimming lyric cues preserves word timing and the excerpt bounds", () => {
  const project = createProject(track);
  project.lyrics = [
    {
      id: "line",
      text: "First line",
      startMs: 49000,
      endMs: 51000,
      words: [{ text: "First", startMs: 49250, endMs: 49800 }],
    },
  ];
  const moved = editCueTiming(project, 0, "move", 20000);
  assert.deepEqual(moved.lyrics[0], {
    id: "line",
    text: "First line",
    startMs: 58000,
    endMs: 60000,
    words: [{ text: "First", startMs: 58250, endMs: 58800 }],
  });
  const trimmed = editCueTiming(moved, 0, "start", 4000);
  assert.equal(trimmed.lyrics[0].startMs, 59750);
  assert.equal(trimmed.lyrics[0].endMs, 60000);
  assert.deepEqual(trimmed.lyrics[0].words, moved.lyrics[0].words);
});

test("sliding the master excerpt preserves the cut duration, scene offsets, and source lyric times", () => {
  const project = createProject(track);
  const moved = slideMixRange(project, 22000, track.durationMs);
  assert.deepEqual(moved.range, { startMs: 60000, endMs: 72000 });
  assert.deepEqual(
    moved.shots.map((shot) => shot.startMs - moved.range.startMs),
    project.shots.map((shot) => shot.startMs - project.range.startMs),
  );
  assert.equal(moved.lyrics, project.lyrics);
});

test("a visual direction changes the editable scene plan while preserving mix and cues", () => {
  const project = createProject(track);
  const next = applyTreatment(
    project,
    "Violet and blue ocean, a slow pull back",
    "kinetic",
  );
  assert.equal(next.look.accent, "#856bff");
  assert.equal(next.look.template, "kinetic");
  assert.equal(next.shots[0].assetId, "glass-tides.jpg");
  assert.equal(next.shots[0].motion, "pull");
  assert.deepEqual(next.audio, project.audio);
  assert.deepEqual(next.range, project.range);
});

test("dropping a shorter master preserves scene identity and selects a valid excerpt", async () => {
  const { useMasterTrack } = await import("../src/studio.mjs");
  const project = createProject(track);
  const replacement = {
    id: "short-mix",
    title: "New mix",
    audioAssetId: "short.mp3",
    durationMs: 8000,
    lyrics: [{ startMs: 200, endMs: 1500, text: "A new mix" }],
  };
  const next = useMasterTrack(project, replacement);
  assert.equal(next.id, project.id);
  assert.equal(next.title, project.title);
  assert.equal(next.audio.assetId, replacement.audioAssetId);
  assert.deepEqual(next.range, { startMs: 0, endMs: 8000 });
  assert.deepEqual(
    next.shots.map(({ id }) => id),
    project.shots.map(({ id }) => id),
  );
  assert.equal(next.shots.at(-1).endMs, 8000);
  assert.equal(next.lyrics[0].text, replacement.lyrics[0].text);
  assert.ok(next.lyrics[0].id);
});

test("a from-scratch project uses only its generated inputs", async () => {
  const { createGeneratedProject } = await import("../src/studio.mjs");
  const generated = {
    ...track,
    id: "new-audio",
    audioAssetId: "new-audio.mp3",
  };
  const image = {
    id: "new-art.png",
    name: "Generated opening visual",
    kind: "image",
  };
  const project = createGeneratedProject({
    title: "Signals After Midnight",
    track: generated,
    artwork: image,
  });
  assert.equal(project.audio.assetId, "new-audio.mp3");
  assert.equal(project.title, "Signals After Midnight");
  assert.equal(project.shots.length, 1);
  assert.equal(project.shots[0].assetId, "new-art.png");
  assert.equal(project.shots[0].startMs, generated.range.startMs);
  assert.equal(project.shots[0].endMs, generated.range.endMs);
});

test("a generated opening clip selects only the playable portion of the mix", async () => {
  const { createGeneratedProject } = await import("../src/studio.mjs");
  const artwork = {
    id: "opening.mp4",
    name: "Opening clip",
    kind: "video",
    durationMs: 8000,
  };
  const project = createGeneratedProject({ title: "", track, artwork });
  assert.deepEqual(project.range, { startMs: 48000, endMs: 56000 });
  assert.deepEqual(
    project.shots.map(({ id, ...shot }) => shot),
    [
      {
        assetId: "opening.mp4",
        name: "Opening clip",
        startMs: 48000,
        endMs: 56000,
        sourceStartMs: 0,
        motion: "still",
      },
    ],
  );
  assert.equal(
    createGeneratedProject({
      title: "",
      track,
      artwork: { ...artwork, durationMs: 15000 },
    }).range.endMs,
    60000,
  );
  assert.equal(
    createGeneratedProject({
      title: "",
      track: { ...track, durationMs: 52000 },
      artwork,
    }).range.endMs,
    52000,
  );
});

test("extending Mix Out keeps interior cuts anchored to the music and caps finite video clips", () => {
  const extended = changeRange(
    greenhouseProject,
    { startMs: 2000, endMs: 30700 },
    greenhouseTrack.durationMs,
    greenhouseAssets,
  );
  assert.deepEqual(extended.range, { startMs: 2000, endMs: 30700 });
  // Interior cuts stay at their exact musical timestamps
  assert.deepEqual(
    extended.shots.slice(0, 3).map(({ startMs, endMs }) => [startMs, endMs]),
    [
      [2000, 8840],
      [8840, 13720],
      [13720, 21000],
    ],
  );
  // Fourth shot ("greenhouse-reveal.mp4", 8000ms) caps at 29000ms instead of freezing
  assert.equal(extended.shots[3].assetId, "greenhouse-reveal.mp4");
  assert.deepEqual([extended.shots[3].startMs, extended.shots[3].endMs], [21000, 29000]);
  // Contiguous filler scene covers the remaining tail [29000, 30700]
  assert.equal(extended.shots.length, 5);
  assert.deepEqual([extended.shots[4].startMs, extended.shots[4].endMs], [29000, 30700]);
});

test("trimming Mix In inward keeps remaining cuts anchored and advances leading sourceStartMs", () => {
  const trimmed = changeRange(
    greenhouseProject,
    { startMs: 4500, endMs: 28000 },
    greenhouseTrack.durationMs,
    greenhouseAssets,
  );
  assert.deepEqual(trimmed.range, { startMs: 4500, endMs: 28000 });
  assert.equal(trimmed.shots.length, 4);
  assert.equal(trimmed.shots[0].startMs, 4500);
  assert.equal(trimmed.shots[0].endMs, 8840);
  assert.equal(trimmed.shots[0].sourceStartMs, 2500);
  assert.deepEqual(
    trimmed.shots.slice(1).map(({ startMs, endMs }) => [startMs, endMs]),
    [
      [8840, 13720],
      [13720, 21000],
      [21000, 28000],
    ],
  );
});

test("insertShotAt, appendVisualShot, and video-aware removeShot preserve contiguous coverage", () => {
  const clip = { id: "insert.mp4", name: "Cutaway", kind: "video", durationMs: 2000 };
  const inserted = insertShotAt(
    greenhouseProject,
    clip.id,
    clip.name,
    5000,
    clip,
  );
  assert.equal(inserted.shots.length, 6);
  assert.deepEqual(
    inserted.shots.slice(0, 3).map(({ startMs, endMs, sourceStartMs }) => [
      startMs,
      endMs,
      sourceStartMs,
    ]),
    [
      [2000, 5000, 0],
      [5000, 7000, 0],
      [7000, 8840, 5000],
    ],
  );

  const appended = appendVisualShot(
    greenhouseProject,
    clip.id,
    clip.name,
    clip,
  );
  assert.equal(appended.range.endMs, 30000);
  assert.equal(appended.shots.at(-1).assetId, clip.id);
  assert.deepEqual(
    [appended.shots.at(-1).startMs, appended.shots.at(-1).endMs],
    [28000, 30000],
  );

  // Removing shot 1 (8840..13720) caps shot 0 (8000ms clip starting at 2000 -> max 10000) and bridges 10000..13720
  const removed = removeShot(
    greenhouseProject,
    greenhouseProject.shots[1].id,
    greenhouseAssets,
  );
  assert.equal(removed.shots[0].endMs, 10000);
  assert.equal(removed.shots[1].startMs, 10000);
  assert.equal(removed.shots[1].endMs, 13720);
  assert.ok(
    removed.shots.every(
      (shot, idx) => idx === 0 || shot.startMs === removed.shots[idx - 1].endMs,
    ),
  );
});

test("insertShotAtSeam and duplicateShot ripple with headroom and split cleanly at track ceiling", () => {
  const clip = {
    id: "broll.mp4",
    name: "Canopy mist",
    kind: "video",
    durationMs: 2200,
  };
  // Greenhouse has range 2000..28000 and audio duration 30700 (2700ms headroom)
  const rippled = insertShotAtSeam(
    greenhouseProject,
    clip.id,
    clip.name,
    1,
    clip,
  );
  assert.equal(rippled.shots.length, 5);
  assert.equal(rippled.range.endMs, 30200);
  assert.equal(rippled.shots[1].assetId, clip.id);
  assert.deepEqual(
    [rippled.shots[1].startMs, rippled.shots[1].endMs],
    [8840, 11040],
  );
  // Subsequent scenes ripple forward without losing any duration
  assert.equal(
    rippled.shots[2].endMs - rippled.shots[2].startMs,
    greenhouseProject.shots[1].endMs - greenhouseProject.shots[1].startMs,
  );

  // At audio ceiling (range.endMs === audio.durationMs), insertShotAtSeam splits cleanly
  const fullProject = {
    ...greenhouseProject,
    range: { startMs: 2000, endMs: 30700 },
    shots: greenhouseProject.shots.map((shot, i) =>
      i === 3 ? { ...shot, endMs: 30700 } : shot,
    ),
  };
  const splitInserted = insertShotAtSeam(
    fullProject,
    clip.id,
    clip.name,
    2,
    clip,
  );
  assert.equal(splitInserted.shots.length, 5);
  assert.equal(splitInserted.range.endMs, 30700);
  assert.equal(splitInserted.shots[2].assetId, clip.id);
  assert.ok(
    splitInserted.shots.every(
      (shot, idx) =>
        idx === 0 || shot.startMs === splitInserted.shots[idx - 1].endMs,
    ),
  );

  // duplicateShot ripples when headroom exists and splits when at ceiling
  const dupRippled = duplicateShot(
    greenhouseProject,
    greenhouseProject.shots[1].id,
  );
  assert.equal(dupRippled.shots.length, 5);
  assert.equal(dupRippled.shots[2].assetId, greenhouseProject.shots[1].assetId);
  assert.notEqual(dupRippled.shots[2].id, greenhouseProject.shots[1].id);

  const dupCeiling = duplicateShot(fullProject, fullProject.shots[1].id);
  assert.equal(dupCeiling.shots.length, 5);
  assert.equal(dupCeiling.range.endMs, 30700);
  assert.equal(dupCeiling.shots[2].assetId, fullProject.shots[1].assetId);
});
