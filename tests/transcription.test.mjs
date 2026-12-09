import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import {
  mkdir,
  mkdtemp,
  rm,
  symlink,
  truncate,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createApiHandler } from "../server/api.mjs";
import { createAssistantHandler } from "../server/gemini.mjs";

const origin = "https://generativelanguage.googleapis.com";
const uploadId = "73c9d8fd-0085-4d20-9089-b56a032c0983.m4a";
const transcript = {
  segments: [
    {
      startMs: 1100,
      endMs: 2500,
      text: "Come back to the glass",
      words: [{ startMs: 1100, endMs: 1320, text: "Come" }],
    },
  ],
};

function providerResult(result) {
  return Response.json({
    candidates: [
      {
        finishReason: "STOP",
        content: { parts: [{ text: JSON.stringify(result) }] },
      },
    ],
  });
}

async function studio(t, { apiKey = "test-key", respond } = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), "studio-transcript-"));
  const assetRoot = join(dataDir, "public");
  const mediaDir = join(assetRoot, "media");
  const uploadedDir = join(dataDir, "assets");
  await Promise.all([
    mkdir(mediaDir, { recursive: true }),
    mkdir(uploadedDir, { recursive: true }),
  ]);
  const bytes = Buffer.from("audio fixture");
  await Promise.all([
    writeFile(join(mediaDir, "song.mp3"), bytes),
    writeFile(join(mediaDir, "picture.png"), bytes),
    writeFile(join(uploadedDir, uploadId), bytes),
    writeFile(join(dataDir, "private.mp3"), bytes),
  ]);
  await symlink(join(dataDir, "private.mp3"), join(mediaDir, "outside.mp3"));

  const requests = [];
  const api = createApiHandler({ dataDir, assetRoot, apiKey: "" });
  const assistant = createAssistantHandler({
    dataDir,
    apiKey,
    resolveAudioTrack: api.resolveAudioTrack,
    async fetchImpl(url, init) {
      assert.equal(new URL(url).origin, origin);
      requests.push({ url, init });
      return respond ? respond(url, init) : providerResult(transcript);
    },
  });
  const server = createServer(async (req, res) => {
    if (req.headers["x-test-guest"]) req.guestAccess = { role: "editor" };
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
  return {
    uploadedDir,
    requests,
    bytes,
    config: () => fetch(`${base}/api/assistant`),
    transcribe: (assetId, headers) =>
      fetch(`${base}/api/assistant/transcribe`, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify({ assetId }),
      }),
  };
}

test("transcribes an existing local track into source-relative timed cues", async (t) => {
  const app = await studio(t);
  assert.equal((await (await app.config()).json()).transcriptionEnabled, true);
  const response = await app.transcribe("song.mp3");
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), transcript);
  assert.equal(app.requests.length, 1);
  const [{ init }] = app.requests;
  const body = JSON.parse(init.body);
  const [{ inlineData }] = body.contents[0].parts;
  assert.equal(inlineData.mimeType, "audio/mpeg");
  assert.deepEqual(Buffer.from(inlineData.data, "base64"), app.bytes);
  assert.equal(body.generationConfig.responseMimeType, "application/json");
  const segments = body.generationConfig.responseJsonSchema.properties.segments;
  const words = segments.items.properties.words;
  assert.equal(segments.maxItems, undefined);
  assert.equal(words.maxItems, undefined);
  assert.deepEqual(words.items.properties.startMs, { type: "integer" });
});

test("returns no cues from an instrumental or silent track", async (t) => {
  const app = await studio(t, {
    respond: () => providerResult({ segments: [] }),
  });
  const response = await app.transcribe("song.mp3");
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { segments: [] });
});

test("rejects unavailable, non-audio, external, guest and cross-site inputs before sending media", async (t) => {
  const app = await studio(t);
  for (const assetId of [
    "missing.mp3",
    "picture.png",
    "outside.mp3",
    "../private.mp3",
    "https://example.com/song.mp3",
  ]) {
    assert.equal((await app.transcribe(assetId)).status, 404, assetId);
  }
  assert.equal(
    (await app.transcribe("song.mp3", { "x-test-guest": "1" })).status,
    403,
  );
  assert.equal(
    (await app.transcribe("song.mp3", { "sec-fetch-site": "cross-site" }))
      .status,
    403,
  );
  assert.equal(app.requests.length, 0);
});

test("reports disabled transcription without attempting a provider request", async (t) => {
  const app = await studio(t, { apiKey: "" });
  assert.equal((await (await app.config()).json()).transcriptionEnabled, false);
  assert.equal((await app.transcribe("song.mp3")).status, 503);
  assert.equal(app.requests.length, 0);
});

test("rejects invalid segment timing and does not expose upstream payloads", async (t) => {
  const app = await studio(t, {
    respond: () =>
      providerResult({
        segments: [{ startMs: 900, endMs: 200, text: "upstream detail" }],
      }),
  });
  const response = await app.transcribe("song.mp3");
  assert.equal(response.status, 502);
  assert.doesNotMatch(await response.text(), /upstream detail/);
});

test("uploads a larger existing track and disposes the temporary provider file", async (t) => {
  const fileName = "files/track-fixture";
  const fileUri = `${origin}/v1beta/${fileName}`;
  const uploadUrl = `${origin}/upload/v1beta/files?upload_id=test`;
  const size = 16 * 1024 * 1024;
  const app = await studio(t, {
    respond(url, init) {
      switch (app.requests.length) {
        case 1:
          assert.equal(String(url), `${origin}/upload/v1beta/files`);
          assert.equal(
            init.headers["x-goog-upload-header-content-type"],
            "audio/m4a",
          );
          assert.equal(
            init.headers["x-goog-upload-header-content-length"],
            String(size),
          );
          return new Response(null, {
            headers: { "x-goog-upload-url": uploadUrl },
          });
        case 2:
          assert.equal(String(url), uploadUrl);
          assert.equal(init.body.size, size);
          return Response.json({
            file: { name: fileName, uri: fileUri, state: "ACTIVE" },
          });
        case 3:
          assert.deepEqual(
            JSON.parse(init.body).contents[0].parts[0].fileData,
            {
              mimeType: "audio/m4a",
              fileUri,
            },
          );
          return providerResult(transcript);
        case 4:
          assert.equal(String(url), fileUri);
          assert.equal(init.method, "DELETE");
          return new Response(null, { status: 204 });
        default:
          throw new Error("Unexpected provider request");
      }
    },
  });
  await truncate(join(app.uploadedDir, uploadId), size);
  const response = await app.transcribe(uploadId);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), transcript);
  assert.equal(app.requests.length, 4);
});

test("does not send audio to an unexpected resumable upload host", async (t) => {
  const app = await studio(t, {
    respond: () =>
      new Response(null, {
        headers: {
          "x-goog-upload-url": "https://example.com/upload/v1beta/files",
        },
      }),
  });
  await truncate(join(app.uploadedDir, uploadId), 16 * 1024 * 1024);
  const response = await app.transcribe(uploadId);
  assert.equal(response.status, 502);
  assert.equal(app.requests.length, 1);
});
