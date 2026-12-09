import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  alignSegmentsToAcousticWords,
  groupAcousticWordsIntoSegments,
  parseAlignerOutput,
} from "../server/acoustic-align.mjs";
import { createApiHandler } from "../server/api.mjs";
import { createAssistantHandler } from "../server/gemini.mjs";

test("parseAlignerOutput strips music notes and multi-token stage directions while merging subwords", () => {
  const words = parseAlignerOutput({
    transcription: [
      { offsets: { from: 0, to: 300 }, text: " (upbeat" },
      { offsets: { from: 300, to: 650 }, text: " music)" },
      { offsets: { from: 400, to: 960 }, text: " ♪ When" },
      { offsets: { from: 960, to: 1160 }, text: " I" },
      { offsets: { from: 1900, to: 2620 }, text: " silver" },
      { offsets: { from: 2620, to: 3180 }, text: "ware" },
      { offsets: { from: 3180, to: 4220 }, text: " drawer" },
      { offsets: { from: 4220, to: 4260 }, text: "," },
      { offsets: { from: 28400, to: 29200 }, text: " [guitar" },
      { offsets: { from: 29200, to: 30100 }, text: " outro]" },
    ],
  });

  assert.deepEqual(words, [
    { startMs: 400, endMs: 960, text: "When" },
    { startMs: 960, endMs: 1160, text: "I" },
    { startMs: 1900, endMs: 3180, text: "silverware" },
    { startMs: 3180, endMs: 4280, text: "drawer," },
  ]);
});

const spoonsAcousticWords = [
  { startMs: 400, endMs: 960, text: "When" },
  { startMs: 960, endMs: 1160, text: "I" },
  { startMs: 1160, endMs: 1660, text: "close" },
  { startMs: 1660, endMs: 1900, text: "the" },
  { startMs: 1900, endMs: 3180, text: "silverware" },
  { startMs: 3180, endMs: 4260, text: "drawer" },
  { startMs: 5150, endMs: 5450, text: "and" },
  { startMs: 5450, endMs: 5900, text: "lock" },
  { startMs: 5900, endMs: 6130, text: "the" },
  { startMs: 6130, endMs: 6860, text: "little" },
  { startMs: 6860, endMs: 7660, text: "metal" },
  { startMs: 7660, endMs: 8900, text: "door" },
  { startMs: 9830, endMs: 10220, text: "Do" },
  { startMs: 10220, endMs: 10560, text: "you" },
  { startMs: 10560, endMs: 11240, text: "little" },
  { startMs: 11240, endMs: 12160, text: "spoons" },
  { startMs: 12160, endMs: 12820, text: "feel" },
  { startMs: 12820, endMs: 13730, text: "sad" },
  { startMs: 14720, endMs: 15650, text: "lonely," },
  { startMs: 15650, endMs: 16580, text: "scared," },
  { startMs: 16580, endMs: 16920, text: "and" },
  { startMs: 16920, endMs: 17580, text: "very" },
  { startMs: 17580, endMs: 18540, text: "bad?" },
  { startMs: 19530, endMs: 20080, text: "Oh" },
  { startMs: 20080, endMs: 20520, text: "my" },
  { startMs: 20520, endMs: 21360, text: "lonely," },
  { startMs: 21360, endMs: 22140, text: "scared," },
  { startMs: 22140, endMs: 22440, text: "and" },
  { startMs: 22440, endMs: 22920, text: "sad" },
  { startMs: 22920, endMs: 23580, text: "spoons." },
  { startMs: 24420, endMs: 24960, text: "Oh" },
  { startMs: 24960, endMs: 25400, text: "my" },
  { startMs: 25400, endMs: 26260, text: "lonely," },
  { startMs: 26260, endMs: 27020, text: "scared," },
  { startMs: 27020, endMs: 27320, text: "and" },
  { startMs: 27320, endMs: 27780, text: "sad" },
  { startMs: 27780, endMs: 28340, text: "spoons." },
];

test("alignSegmentsToAcousticWords snaps drifted segments to real word-level DTW intervals and drops phantom trailing lines", () => {
  const driftedLlmSegments = [
    { startMs: 0, endMs: 3310, text: "When I close the silverware drawer" },
    { startMs: 3310, endMs: 7070, text: "and lock the little metal door" },
    { startMs: 7070, endMs: 10310, text: "Do you little spoons feel sad" },
    { startMs: 10310, endMs: 14120, text: "lonely, scared, and very bad?" },
    { startMs: 14120, endMs: 17380, text: "Oh my lonely, scared, and sad spoons." },
    { startMs: 17380, endMs: 20930, text: "Oh my lonely, scared, and sad spoons." },
    // Hallucinated 7th line with no acoustic backing:
    { startMs: 20930, endMs: 24500, text: "Oh my lonely, scared, and sad spoons." },
  ];

  const { segments } = alignSegmentsToAcousticWords(
    driftedLlmSegments,
    spoonsAcousticWords,
  );

  assert.equal(segments.length, 6);
  assert.deepEqual(
    segments.map((s) => [s.startMs, s.endMs, s.text]),
    [
      [400, 4260, "When I close the silverware drawer"],
      [5150, 8900, "and lock the little metal door"],
      [9830, 13730, "Do you little spoons feel sad"],
      [14720, 18540, "lonely, scared, and very bad?"],
      [19530, 23580, "Oh my lonely, scared, and sad spoons."],
      [24420, 28340, "Oh my lonely, scared, and sad spoons."],
    ],
  );
  assert.equal(segments[0].words.length, 6);
  assert.deepEqual(segments[0].words[0], {
    startMs: 400,
    endMs: 960,
    text: "When",
  });
  assert.deepEqual(segments[5].words.at(-1), {
    startMs: 27780,
    endMs: 28340,
    text: "spoons.",
  });
});

test("alignSegmentsToAcousticWords suppresses stray ASR noise on instrumental tracks and aligns partial lyric excerpts", () => {
  assert.deepEqual(alignSegmentsToAcousticWords([], spoonsAcousticWords), {
    segments: [],
  });

  const partialExcerpt = [
    { startMs: 0, endMs: 0, text: "Do you little spoons feel sad" },
    { startMs: 0, endMs: 0, text: "lonely, scared, and very bad?" },
  ];
  const { segments } = alignSegmentsToAcousticWords(
    partialExcerpt,
    spoonsAcousticWords,
    { preserveReferenceLines: true },
  );
  assert.deepEqual(
    segments.map((s) => [s.startMs, s.endMs, s.text]),
    [
      [9830, 13730, "Do you little spoons feel sad"],
      [14720, 18540, "lonely, scared, and very bad?"],
    ],
  );

  const fallback = groupAcousticWordsIntoSegments(spoonsAcousticWords);
  assert.equal(fallback.length, 6);
});

test("assistant transcribe endpoint fuses acoustic word alignment and supports direct lyric timing sync", async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), "studio-align-api-"));
  const assetRoot = join(dataDir, "public");
  const mediaDir = join(assetRoot, "media");
  await mkdir(mediaDir, { recursive: true });
  await writeFile(join(mediaDir, "spoons.mp3"), Buffer.from("mp3 fixture"));

  let llmCalls = 0;
  const api = createApiHandler({ dataDir, assetRoot, apiKey: "" });
  const assistant = createAssistantHandler({
    dataDir,
    apiKey: "test-key",
    resolveAudioTrack: api.resolveAudioTrack,
    alignAudio: async () => spoonsAcousticWords,
    async fetchImpl() {
      llmCalls += 1;
      return Response.json({
        candidates: [
          {
            finishReason: "STOP",
            content: {
              parts: [
                {
                  text: JSON.stringify({
                    segments: [
                      {
                        startMs: 0,
                        endMs: 3000,
                        text: "When I close the silverware drawer",
                      },
                      {
                        startMs: 3000,
                        endMs: 6000,
                        text: "and lock the little metal door",
                      },
                      {
                        startMs: 6000,
                        endMs: 9000,
                        text: "Do you little spoons feel sad",
                      },
                      {
                        startMs: 9000,
                        endMs: 12000,
                        text: "lonely, scared, and very bad?",
                      },
                      {
                        startMs: 12000,
                        endMs: 15000,
                        text: "Oh my lonely, scared, and sad spoons.",
                      },
                      {
                        startMs: 15000,
                        endMs: 18000,
                        text: "Oh my lonely, scared, and sad spoons.",
                      },
                    ],
                  }),
                },
              ],
            },
          },
        ],
      });
    },
  });

  const server = createServer(async (req, res) => {
    if (!(await assistant(req, res)) && !(await api(req, res)))
      res.writeHead(404).end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
    await api.close();
    await rm(dataDir, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${server.address().port}`;

  // 1. Full transcribe fuses text with acoustic word intervals
  const fullRes = await fetch(`${base}/api/assistant/transcribe`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ assetId: "spoons.mp3" }),
  });
  assert.equal(fullRes.status, 200);
  const fullBody = await fullRes.json();
  assert.equal(llmCalls, 1);
  assert.equal(fullBody.segments.length, 6);
  assert.equal(fullBody.segments[0].startMs, 400);
  assert.equal(fullBody.segments[5].startMs, 24420);
  assert.equal(fullBody.segments[5].endMs, 28340);

  // 2. Direct sync with reference lyrics skips LLM call and aligns directly
  const syncRes = await fetch(`${base}/api/assistant/transcribe`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      assetId: "spoons.mp3",
      lyrics: [
        "When I close the silverware drawer",
        "and lock the little metal door",
      ],
    }),
  });
  assert.equal(syncRes.status, 200);
  const syncBody = await syncRes.json();
  assert.equal(llmCalls, 1);
  assert.deepEqual(
    syncBody.segments.map((s) => [s.startMs, s.endMs, s.words.length]),
    [
      [400, 4260, 6],
      [5150, 8900, 6],
    ],
  );
});
