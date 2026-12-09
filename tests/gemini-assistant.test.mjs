import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { applyAssistantEdits } from "../src/assistant-edits.mjs";
import { createAssistantHandler } from "../server/gemini.mjs";

const project = {
  id: "project-a",
  title: "Night Signal",
  audio: { assetId: "track.mp3", projectOriginMs: 0 },
  range: { startMs: 48000, endMs: 60000 },
  format: "portrait",
  look: { lyrics: "line", template: "cinematic" },
  shots: [
    {
      id: "shot-a",
      assetId: "night-platform.jpg",
      motion: "push",
      startMs: 48000,
      endMs: 54000,
      sourceStartMs: 0,
    },
    {
      id: "shot-b",
      assetId: "signal-tunnel.jpg",
      motion: "pan",
      startMs: 54000,
      endMs: 60000,
      sourceStartMs: 0,
    },
  ],
  lyrics: [
    {
      startMs: 49300,
      endMs: 52000,
      text: "Leave the station lights on",
      words: [{ startMs: 49300, endMs: 49800, text: "Leave" }],
    },
  ],
};

async function listen(t, handler) {
  const server = createServer(handler);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}`;
}

async function start(t, options = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), "editframe-gemini-test-"));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const handler = createAssistantHandler({ dataDir, ...options });
  const address = await listen(t, async (req, res) => {
    if (!(await handler(req, res))) res.writeHead(404).end();
  });
  return { address, dataDir };
}

const post = (address, pathname, body, headers = {}) =>
  fetch(address + pathname, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });

function content(parts) {
  return { candidates: [{ finishReason: "STOP", content: { parts } }] };
}

async function geminiFixture(t, reply) {
  const requests = [];
  const address = await listen(t, async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const record = {
      url: req.url,
      key: req.headers["x-goog-api-key"],
      revision: req.headers["api-revision"],
      body: JSON.parse(raw),
    };
    requests.push(record);
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(reply(record)));
  });
  const fetchImpl = (url, init) => {
    const request = new URL(url);
    assert.equal(request.origin, "https://generativelanguage.googleapis.com");
    return fetch(address + request.pathname + request.search, init);
  };
  return { requests, fetchImpl };
}

test("applies an immutable validated edit proposal and rejects stale targets as a batch", () => {
  const result = applyAssistantEdits(project, [
    { type: "set_format", value: "square" },
    { type: "set_shot_motion", shotId: "shot-b", value: "pull" },
    {
      type: "set_lyric_text",
      startMs: 49300,
      endMs: 52000,
      value: "Hold the lights",
    },
  ]);
  assert.equal(result.format, "square");
  assert.equal(result.shots[1].motion, "pull");
  assert.equal(result.lyrics[0].text, "Hold the lights");
  assert.equal(result.lyrics[0].words, undefined);
  assert.equal(project.format, "portrait");
  assert.equal(project.shots[1].motion, "pan");
  assert.throws(
    () =>
      applyAssistantEdits(project, [
        { type: "set_format", value: "square" },
        { type: "set_shot_motion", shotId: "missing-shot", value: "pull" },
      ]),
    /shot/i,
  );
  assert.equal(project.format, "portrait");
  assert.throws(
    () =>
      applyAssistantEdits(project, [
        {
          type: "replace_shot_artwork",
          shotId: "shot-a",
          assetId: "https://outside.test/image.jpg",
        },
      ]),
    /artwork|media/i,
  );
});

test("uses local commands with no model key and rejects cross-origin calls", async (t) => {
  const { address } = await start(t, {
    apiKey: "",
    fetchImpl: () => assert.fail("Unexpected Gemini call"),
  });
  const status = await fetch(address + "/api/assistant");
  assert.deepEqual(await status.json(), {
    source: "local",
    artworkEnabled: false,
    musicEnabled: false,
    videoEnabled: false,
  });
  const response = await post(address, "/api/assistant", {
    message: "Make it square",
    project,
  });
  const proposal = await response.json();
  assert.equal(proposal.source, "local");
  assert.deepEqual(proposal.operations, [
    { type: "set_format", value: "square" },
  ]);
  const compound = await post(address, "/api/assistant", {
    message: "Switch to karaoke lyrics and add a waveform",
    project,
  });
  assert.deepEqual((await compound.json()).operations, [
    { type: "set_lyrics", value: "karaoke" },
    { type: "set_waveform", value: true },
  ]);
  const motion = await post(address, "/api/assistant", {
    message: "Use a slow push in on this scene",
    project,
    selectedShotId: "shot-b",
  });
  assert.deepEqual((await motion.json()).operations, [
    { type: "set_shot_motion", shotId: "shot-b", value: "push" },
  ]);
  const walkthrough = await post(address, "/api/assistant", {
    message: "Set the lyric position to bottom and set track title visibility to false.",
    project,
  });
  assert.deepEqual((await walkthrough.json()).operations, [
    { type: "set_lyric_position", value: "bottom" },
    { type: "set_title_visible", value: false },
  ]);
  const denied = await post(
    address,
    "/api/assistant",
    { message: "Make it square", project },
    { origin: "https://outside.test" },
  );
  assert.equal(denied.status, 403);
  const artwork = await post(address, "/api/assistant/artwork", {
    prompt: "Night station",
  });
  assert.equal(artwork.status, 503);
  const music = await post(address, "/api/assistant/music", {
    prompt: "An acoustic waltz.",
    title: "Local Demo",
  });
  assert.equal(music.status, 503);
  const video = await post(address, "/api/assistant/video", {
    prompt: "A slow pan across a railway platform.",
    title: "Platform",
    format: "portrait",
    durationSeconds: 8,
  });
  assert.equal(video.status, 503);
});

test("keeps assistant edits inside the selected scope", async (t) => {
  const { address } = await start(t, { apiKey: "" });
  const selectedProject = {
    ...project,
    lyrics: [{ ...project.lyrics[0], id: "opening" }],
  };
  const target = { kind: "lyric", id: "opening" };
  const suggest = (message) =>
    post(address, "/api/assistant", {
      message,
      target,
      project: selectedProject,
    }).then((response) => response.json());
  assert.deepEqual((await suggest("Move this lyric to the top")).operations, [
    { type: "set_cue_position", cueId: "opening", value: "top" },
  ]);
  const wide = await suggest("Make it square");
  assert.deepEqual(wide.operations, []);
  assert.match(wide.message, /Whole project/);
});

test("uses structured Gemini output and refuses invalid returned operations", async (t) => {
  let bad = false;
  const { requests, fetchImpl } = await geminiFixture(t, () =>
    content([
      {
        text: JSON.stringify({
          message: "Use a square canvas.",
          operations: [
            { type: bad ? "publish" : "set_format", value: "square" },
          ],
        }),
      },
    ]),
  );
  const { address } = await start(t, {
    apiKey: "fixture-secret",
    textModel: "test-text-model",
    fetchImpl,
  });
  const data = {
    message: "Make it square",
    project,
    history: Array.from({ length: 8 }, (_, i) => ({
      role: "user",
      text: `Past instruction ${i}`,
    })),
    assets: {
      "hidden.jpg": {
        name: "An image",
        kind: "image",
        src: "https://private.test/token?secret",
      },
    },
  };
  const response = await post(address, "/api/assistant", data);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).source, "service");
  assert.equal(
    requests[0].url,
    "/v1beta/models/test-text-model:generateContent",
  );
  assert.equal(requests[0].key, "fixture-secret");
  assert.equal(
    requests[0].body.generationConfig.responseMimeType,
    "application/json",
  );
  assert.equal(
    requests[0].body.generationConfig.responseJsonSchema.type,
    "object",
  );
  const motionSchema =
    requests[0].body.generationConfig.responseJsonSchema.properties.operations.items.anyOf?.find(
      (operation) => operation.properties.type.enum[0] === "set_shot_motion",
    );
  assert.deepEqual(motionSchema?.required, ["type", "shotId", "value"]);
  assert.deepEqual(motionSchema.properties.value.enum, [
    "still",
    "push",
    "pull",
    "pan",
  ]);
  assert.doesNotMatch(
    JSON.stringify(requests[0].body),
    /private\.test|fixture-secret/,
  );
  const context = JSON.parse(requests[0].body.contents[0].parts[0].text);
  assert.equal(context.recentTurns.length, 6);
  assert.equal(context.recentTurns[0].text, "Past instruction 2");

  bad = true;
  const rejected = await post(address, "/api/assistant", data);
  assert.equal(rejected.status, 502);
  assert.match((await rejected.json()).error, /review|proposal|edit/i);
});

test("generates artwork into the existing authorized media path", async (t) => {
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aS4cAAAAASUVORK5CYII=",
    "base64",
  );
  const { requests, fetchImpl } = await geminiFixture(t, () =>
    content([
      {
        thought: true,
        inlineData: { mimeType: "image/png", data: "bad-preview" },
      },
      { inlineData: { mimeType: "image/png", data: png.toString("base64") } },
    ]),
  );
  const { address, dataDir } = await start(t, {
    apiKey: "fixture-secret",
    imageModel: "test-image-model",
    fetchImpl,
  });
  const response = await post(address, "/api/assistant/artwork", {
    prompt: "Thread a silver train through pink fog.",
    format: "portrait",
  });
  assert.equal(response.status, 201);
  const { source, asset } = await response.json();
  assert.equal(source, "service");
  assert.equal(asset.kind, "image");
  assert.match(asset.id, /^[a-f0-9-]{36}\.png$/);
  assert.equal(asset.src, "/api/assets/" + asset.id);
  assert.equal(asset.byteSize, png.length);
  assert.deepEqual(await readFile(join(dataDir, "assets", asset.id)), png);
  assert.equal(
    requests[0].body.generationConfig.imageConfig.aspectRatio,
    "9:16",
  );
});

test("imports Lyria audio from mixed output steps and returns untimed lyrics", async (t) => {
  const audio = (
    await readFile(new URL("../public/media/night-signal.mp3", import.meta.url))
  ).subarray(0, 4096);
  const data = audio.toString("base64");
  const { requests, fetchImpl } = await geminiFixture(t, () => ({
    status: "completed",
    steps: [
      { type: "thought", content: [{ type: "text", text: "Private reason" }] },
      {
        type: "model_output",
        content: [
          { type: "text", text: "[Verse]\nNeon on the window" },
          { type: "audio", mime_type: "audio/mp3", data },
        ],
      },
      {
        type: "model_output",
        content: [{ type: "text", text: "[Outro]\nFade into the rain" }],
      },
    ],
  }));
  const { address, dataDir } = await start(t, {
    apiKey: "fixture-secret",
    musicModel: "test-lyria-model",
    fetchImpl,
  });
  const config = await (await fetch(address + "/api/assistant")).json();
  assert.equal(config.musicEnabled, true);
  const response = await post(address, "/api/assistant/music", {
    prompt: "A dreamy four-on-the-floor song.",
    title: "Neon Rain",
  });
  assert.equal(response.status, 201);
  const { source, asset, lyrics } = await response.json();
  assert.equal(source, "service");
  assert.equal(asset.kind, "audio");
  assert.equal(asset.name, "Neon Rain");
  assert.match(asset.id, /^[a-f0-9-]{36}\.mp3$/);
  assert.equal(asset.src, "/api/assets/" + asset.id);
  assert.equal(asset.byteSize, audio.length);
  assert.equal(
    lyrics,
    "[Verse]\nNeon on the window\n[Outro]\nFade into the rain",
  );
  assert.deepEqual(await readFile(join(dataDir, "assets", asset.id)), audio);
  assert.equal(requests[0].url, "/v1beta/interactions");
  assert.equal(requests[0].revision, "2026-05-20");
  assert.deepEqual(requests[0].body, {
    model: "test-lyria-model",
    input: "A dreamy four-on-the-floor song.",
    store: false,
  });
});

test("rejects non-MP3 music output without creating a media file", async (t) => {
  const { requests, fetchImpl } = await geminiFixture(t, () => ({
    status: "completed",
    steps: [
      {
        type: "model_output",
        content: [
          {
            type: "audio",
            mime_type: "audio/mpeg",
            data: Buffer.from("ID3 but this file is not audio").toString(
              "base64",
            ),
          },
        ],
      },
    ],
  }));
  const { address, dataDir } = await start(t, {
    apiKey: "fixture-secret",
    fetchImpl,
  });
  const response = await post(address, "/api/assistant/music", {
    title: "Unusable",
    prompt: "A dreamy four-on-the-floor song.",
  });
  assert.equal(response.status, 502);
  assert.match((await response.json()).error, /MP3/i);
  assert.equal(requests[0].body.model, "lyria-3-clip-preview");
  await assert.rejects(readdir(join(dataDir, "assets")), { code: "ENOENT" });
});

// One blue 16×16 H.264 frame in a complete fast-start MP4 container.
const shotMp4 = Buffer.from(
  "AAAAIGZ0eXBpc29tAAACAGlzb21pc28yYXZjMW1wNDEAAAMMbW9vdgAAAGxtdmhkAAAAAAAAAAAAAAAAAAAD6AAAA+gAAQAAAQAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAgAAAjd0cmFrAAAAXHRraGQAAAADAAAAAAAAAAAAAAABAAAAAAAAA+gAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAABAAAAAQAAAAAAAkZWR0cwAAABxlbHN0AAAAAAAAAAEAAAPoAAAAAAABAAAAAAGvbWRpYQAAACBtZGhkAAAAAAAAAAAAAAAAAABAAAAAQABVxAAAAAAALWhkbHIAAAAAAAAAAHZpZGUAAAAAAAAAAAAAAABWaWRlb0hhbmRsZXIAAAABWm1pbmYAAAAUdm1oZAAAAAEAAAAAAAAAAAAAACRkaW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAAAQAAARpzdGJsAAAAtnN0c2QAAAAAAAAAAQAAAKZhdmMxAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAABAAEABIAAAASAAAAAAAAAABFExhdmM2MS4zLjEwMCBsaWJ4MjY0AAAAAAAAAAAAAAAAGP//AAAALGF2Y0MBQsAK/+EAFWdCwAraewEQAAADABAAAAMAKPEiagEABGjOD8gAAAAQcGFzcAAAAAEAAAABAAAAFGJ0cnQAAAAAAAAAuAAAALgAAAAYc3R0cwAAAAAAAAABAAAAAQAAQAAAAAAcc3RzYwAAAAAAAAABAAAAAQAAAAEAAAABAAAAFHN0c3oAAAAAAAAAFwAAAAEAAAAUc3RjbwAAAAAAAAABAAADPAAAAGF1ZHRhAAAAWW1ldGEAAAAAAAAAIWhkbHIAAAAAAAAAAG1kaXJhcHBsAAAAAAAAAAAAAAAALGlsc3QAAAAkqXRvbwAAABxkYXRhAAAAAQAAAABMYXZmNjEuMS4xMDAAAAAIZnJlZQAAAB9tZGF0AAAAE2WIhDoRigACMXHAAEPKOAAIBeA=",
  "base64",
);

test("requests inline generated video and persists it under the shared MP4 asset route", async (t) => {
  const { requests, fetchImpl } = await geminiFixture(t, () => ({
    status: "completed",
    steps: [
      { type: "thought", content: [{ type: "video", data: "ignore this" }] },
      {
        type: "model_output",
        content: [
          { type: "text", text: "The shot is finished." },
          {
            type: "video",
            mime_type: "video/mp4",
            data: shotMp4.toString("base64"),
          },
        ],
      },
    ],
  }));
  const { address, dataDir } = await start(t, {
    apiKey: "fixture-secret",
    videoModel: "test-video-model",
    fetchImpl,
  });
  const config = await (await fetch(address + "/api/assistant")).json();
  assert.equal(config.videoEnabled, true);
  const response = await post(address, "/api/assistant/video", {
    prompt: "Slow dolly toward one lantern across the platform.",
    title: "Station Light",
    format: "portrait",
    durationSeconds: 8,
  });
  assert.equal(response.status, 201);
  const { source, asset } = await response.json();
  assert.equal(source, "service");
  assert.equal(asset.kind, "video");
  assert.equal(asset.name, "Station Light");
  assert.match(asset.id, /^[a-f0-9-]{36}\.mp4$/);
  assert.equal(asset.src, "/api/assets/" + asset.id);
  assert.equal(asset.byteSize, shotMp4.length);
  assert.deepEqual(await readFile(join(dataDir, "assets", asset.id)), shotMp4);
  assert.equal(requests[0].url, "/v1beta/interactions");
  assert.equal(requests[0].revision, "2026-05-20");
  assert.deepEqual(requests[0].body, {
    model: "test-video-model",
    input: "Slow dolly toward one lantern across the platform.",
    store: false,
    response_format: {
      type: "video",
      delivery: "inline",
      aspect_ratio: "9:16",
      duration: "8s",
      resolution: "720p",
    },
  });
});

test("rejects unsupported clip settings and truncated MP4 without writing media", async (t) => {
  const { requests, fetchImpl } = await geminiFixture(t, () => ({
    status: "completed",
    steps: [
      {
        type: "model_output",
        content: [
          {
            type: "video",
            mime_type: "video/mp4",
            data: shotMp4.subarray(0, -8).toString("base64"),
          },
        ],
      },
    ],
  }));
  const { address, dataDir } = await start(t, {
    apiKey: "fixture-secret",
    fetchImpl,
  });
  const pathname = "/api/assistant/video";
  const video = {
    prompt: "A static dusk scene.",
    title: "Dusk",
    durationSeconds: 5,
    format: "landscape",
  };
  assert.equal(
    (await post(address, pathname, { ...video, format: "square" })).status,
    400,
  );
  assert.equal(
    (await post(address, pathname, { ...video, durationSeconds: 16 })).status,
    400,
  );
  assert.equal(requests.length, 0);
  const response = await post(address, pathname, video);
  assert.equal(response.status, 502);
  assert.match((await response.json()).error, /MP4/i);
  assert.equal(requests[0].body.model, "gemini-omni-1.2-flash");
  assert.equal(requests[0].body.response_format.aspect_ratio, "16:9");
  await assert.rejects(readdir(join(dataDir, "assets")), { code: "ENOENT" });
});
