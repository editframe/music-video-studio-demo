import assert from "node:assert/strict";
import test from "node:test";
import { createGeneratedProject, createProject, useMasterTrack } from "../src/studio.mjs";
import { transcriptCues, updateCueWords } from "../src/transcription.mjs";

test("transcript lines and words follow a bounced mix's project offset", () => {
  const cues = transcriptCues(
    [
      {
        startMs: 250,
        endMs: 750,
        text: "Hello there",
        words: [
          { startMs: 245, endMs: 467, text: "Hello" },
          { startMs: 475, endMs: 755, text: "there" },
        ],
      },
    ],
    { projectOriginMs: 2500, durationMs: 3000 },
    () => "line-one",
  );
  assert.deepEqual(cues, [
    {
      id: "line-one",
      startMs: 2750,
      endMs: 3250,
      text: "Hello there",
      words: [
        { startMs: 2750, endMs: 2967, text: "Hello" },
        { startMs: 2975, endMs: 3250, text: "there" },
      ],
    },
  ]);
});

test("transcript cues are sorted and clipped to the track and project time domain", () => {
  const cues = transcriptCues(
    [
      { startMs: 900, endMs: 1600, text: "Second" },
      { startMs: 10, endMs: 300, text: "First" },
      { startMs: 20, endMs: 80, text: "Before the project" },
      { startMs: 1600, endMs: 1900, text: "Past the audio" },
    ],
    { projectOriginMs: -100, durationMs: 1200 },
  );
  assert.deepEqual(
    cues.map(({ startMs, endMs, text }) => [startMs, endMs, text]),
    [
      [0, 200, "First"],
      [800, 1100, "Second"],
    ],
  );
  assert.deepEqual(
    transcriptCues([], { projectOriginMs: 0, durationMs: 1000 }),
    [],
  );
});

test("updateCueWords preserves acoustic word anchors across inline text edits", () => {
  const cue = {
    id: "cue-1",
    startMs: 400,
    endMs: 4260,
    text: "When I close the silverware drawer",
    words: [
      { startMs: 400, endMs: 960, text: "When" },
      { startMs: 960, endMs: 1160, text: "I" },
      { startMs: 1160, endMs: 1660, text: "close" },
      { startMs: 1660, endMs: 1900, text: "the" },
      { startMs: 1900, endMs: 3180, text: "silverware" },
      { startMs: 3180, endMs: 4260, text: "drawer" },
    ],
  };

  // Same word count preserves exact timestamps
  const sameCount = updateCueWords(cue, "When I shut the silverware drawer!");
  assert.deepEqual(sameCount[2], { startMs: 1160, endMs: 1660, text: "shut" });
  assert.deepEqual(sameCount[5], {
    startMs: 3180,
    endMs: 4260,
    text: "drawer!",
  });

  // Splitting one interior word preserves unchanged prefix and suffix timestamps
  const splitInterior = updateCueWords(
    cue,
    "When I close the old wooden drawer",
  );
  assert.equal(splitInterior.length, 7);
  assert.deepEqual(splitInterior.slice(0, 4), cue.words.slice(0, 4));
  assert.deepEqual(splitInterior.at(-1), cue.words.at(-1));
  assert.equal(splitInterior[4].startMs, 1900);
  assert.equal(splitInterior[5].endMs, 3180);
  assert.ok(splitInterior[4].endMs === splitInterior[5].startMs);
});

test("generated and swapped tracks with word-timed lyrics automatically activate karaoke display", () => {
  const timedTrack = {
    id: "synced-score",
    title: "Synced Score",
    audioAssetId: "synced.mp3",
    durationMs: 12000,
    range: { startMs: 0, endMs: 8000 },
    lyrics: [
      {
        startMs: 400,
        endMs: 2200,
        text: "First sung line",
        words: [
          { startMs: 400, endMs: 900, text: "First" },
          { startMs: 900, endMs: 1500, text: "sung" },
          { startMs: 1500, endMs: 2200, text: "line" },
        ],
      },
    ],
  };
  const fromScratch = createGeneratedProject({
    title: "Karaoke Ready",
    track: timedTrack,
    artwork: { id: "cover.png", name: "Cover", kind: "image" },
  });
  assert.equal(fromScratch.look.lyrics, "karaoke");

  const base = createProject({
    ...timedTrack,
    id: "silent",
    lyrics: [],
  });
  assert.equal(base.look.lyrics, "line");
  const swapped = useMasterTrack(base, timedTrack);
  assert.equal(swapped.look.lyrics, "karaoke");
});
