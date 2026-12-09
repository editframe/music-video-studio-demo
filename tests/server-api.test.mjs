import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { createApiHandler } from "../server/api.mjs";

const MIX_ID = "a91156cd-046c-46aa-9cdb-d3fcec8a91a1";
const ART_ID = "a91156cd-046c-46aa-9cdb-d3fcec8a91a2";
const RENDER_ID = "a91156cd-046c-46aa-9cdb-d3fcec8a91a3";

async function serve(t, handler) {
  const server = createServer((req, res) => {
    Promise.resolve(handler(req, res))
      .then((handled) => {
        if (handled === false) res.writeHead(404).end();
      })
      .catch((error) => {
        res.writeHead(500).end(String(error));
      });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    await handler.close?.();
    server.closeAllConnections();
    server.close();
  });
  return `http://127.0.0.1:${server.address().port}`;
}

async function directories(t) {
  const root = await mkdtemp(join(tmpdir(), "music-studio-api-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const assetRoot = join(root, "public");
  const dataDir = join(root, "data");
  await mkdir(join(assetRoot, "media"), { recursive: true });
  await writeFile(join(assetRoot, "media", "mix.mp3"), "test audio");
  await writeFile(join(assetRoot, "media", "cover.jpg"), "test art");
  return { assetRoot, dataDir, pollIntervalMs: 10 };
}

function reply(res, body, status = 200) {
  res
    .writeHead(status, { "Content-Type": "application/json" })
    .end(JSON.stringify(body));
}

async function inspect(url, options) {
  const response = await fetch(url, options);
  return { status: response.status, data: await response.json() };
}

function submit(base, payload) {
  return inspect(base + "/api/renders", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}

async function until(check) {
  const start = Date.now();
  do {
    const result = await check();
    if (result) return result;
    await delay(20);
  } while (Date.now() - start < 4000);
  throw new Error("Timed out waiting for a saved job state");
}

function projectPayload(requestId = "example-request") {
  return {
    requestId,
    project: {
      id: "demo-project",
      title: "Night Signal",
      mixRevisionId: "mix-v1",
      audio: { assetId: "mix", projectOriginMs: 0 },
      range: { startMs: 48000, endMs: 60000 },
      shots: [
        {
          id: "shot-1",
          assetId: "cover",
          startMs: 48000,
          endMs: 60000,
          motion: "still",
        },
      ],
      lyrics: [{ startMs: 49300, endMs: 52000, text: "Leave the lights on" }],
      look: { accent: "#e7fe74", lyrics: "line", title: true },
      format: "portrait",
    },
    assets: {
      mix: { src: "/media/mix.mp3", kind: "audio" },
      cover: { src: "/media/cover.jpg", kind: "image" },
    },
  };
}

test("Studio locates private Editframe playback once per local clip across reloads", async (t) => {
  const dirs = await directories(t);
  const assetName = "greenhouse-test.mp4";
  const assetPath = join(dirs.assetRoot, "media", assetName);
  await writeFile(assetPath, "original video");
  const files = new Map();
  const expiredFiles = new Set();
  const reapedReplacement = "a91156cd-046c-46aa-9cdb-d3fcec8a91a4";
  let manifestAvailable = true;
  let manifestOrigin;
  let stageCount = 0;
  const provider = await serve(t, async (req, res) => {
    const url = new URL(req.url, provider);
    assert.equal(req.headers.authorization, "Bearer ef_studio_test");
    if (url.pathname === "/api/v1/files" && req.method === "POST") {
      const chunks = [];
      for await (const bytes of req) chunks.push(bytes);
      const payload = JSON.parse(Buffer.concat(chunks).toString());
      assert.equal(payload.type, "video");
      assert.equal(payload.md5.length, 32);
      assert.ok(Date.parse(payload.expires_at) - Date.now() > 86400000);
      const id = [MIX_ID, ART_ID, RENDER_ID, reapedReplacement][stageCount++];
      files.set(id, "created");
      return reply(res, { id, status: "created" }, 201);
    }
    const [, id, action] =
      /^\/api\/v1\/files\/([a-f0-9-]{36})(?:\/(upload|variants))?$/.exec(
        url.pathname,
      ) ?? [];
    if (!files.has(id)) return res.writeHead(404).end();
    if (action === "upload") {
      if (req.method === "GET") return reply(res, {}, 202);
      for await (const _ of req) {
        // Reads the copied source before marking the file ready.
      }
      files.set(id, "ready");
      return reply(res, {}, 201);
    }
    if (action === "variants") {
      assert.equal(files.get(id), "ready");
      if (!manifestAvailable) return res.writeHead(404).end();
      if (expiredFiles.has(id)) return res.writeHead(410).end();
      const location =
        (manifestOrigin ?? provider) +
        "/api/v1/variants?playback_token=file-" +
        id;
      return res.writeHead(307, { Location: location }).end();
    }
    return reply(res, {
      id,
      status: files.get(id),
      expires_at: expiredFiles.has(id) ? "2026-01-01T00:00:00.000Z" : null,
    });
  });
  async function open() {
    const api = createApiHandler({
      ...dirs,
      host: provider,
      apiKey: "ef_studio_test",
    });
    t.after(() => api.close());
    return serve(t, async (req, res) => {
      if (req.headers.cookie === "studio=account")
        req.studioIdentity = { userId: "account" };
      if (req.headers.cookie === "studio=guest")
        req.guestAccess = { role: "viewer" };
      return api(req, res);
    });
  }
  const base = await open();
  const locator =
    "/api/media-preview?src=" + encodeURIComponent("/media/" + assetName);
  const account = { headers: { Cookie: "studio=account" }, redirect: "manual" };
  const guest = { headers: { Cookie: "studio=guest" }, redirect: "manual" };
  assert.equal((await fetch(base + locator, guest)).status, 403);
  assert.equal(
    (
      await fetch(
        base + "/api/media-preview?src=https://untrusted.example/video.mp4",
        account,
      )
    ).status,
    404,
  );
  const [first, concurrent] = await Promise.all([
    fetch(base + locator, account),
    fetch(base + locator, account),
  ]);
  assert.equal(first.status, 307);
  const firstLocation =
    provider + "/api/v1/variants?playback_token=file-" + MIX_ID;
  assert.equal(first.headers.get("Location"), firstLocation);
  assert.equal(first.headers.get("Cache-Control"), "no-store");
  assert.equal(concurrent.headers.get("Location"), firstLocation);
  assert.equal(stageCount, 1);
  const restarted = await open();
  const again = await fetch(restarted + locator, account);
  assert.equal(again.headers.get("Location"), firstLocation);
  assert.equal(stageCount, 1);

  manifestAvailable = false;
  assert.equal((await fetch(restarted + locator, account)).status, 404);
  assert.equal(stageCount, 1);
  manifestAvailable = true;
  manifestOrigin = "https://untrusted.example";
  assert.equal((await fetch(restarted + locator, account)).status, 500);
  manifestOrigin = provider;

  await writeFile(assetPath, "new local clip");
  const replaced = await fetch(restarted + locator, account);
  assert.equal(
    replaced.headers.get("Location"),
    provider + "/api/v1/variants?playback_token=file-" + ART_ID,
  );
  assert.equal(stageCount, 2);
  expiredFiles.add(ART_ID);
  const expired = await fetch(restarted + locator, account);
  assert.equal(
    expired.headers.get("Location"),
    provider + "/api/v1/variants?playback_token=file-" + RENDER_ID,
  );
  assert.equal(stageCount, 3);
  files.delete(RENDER_ID);
  const reaped = await fetch(restarted + locator, account);
  assert.equal(
    reaped.headers.get("Location"),
    provider + "/api/v1/variants?playback_token=file-" + reapedReplacement,
  );
  assert.equal(stageCount, 4);

  for (const retired of [
    "/api/playback/media/" + assetName + "/window/high.mp4?window=0",
    "/api/jit-source/media/0.invalid/" + assetName,
  ]) {
    assert.equal((await fetch(base + retired, account)).status, 404);
  }
});

test("hosted submission restarts with the same immutable payload and provider key", async (t) => {
  const dirs = await directories(t);
  const creates = [];
  const files = new Map();
  let providerStatus = "rendering";
  let progressResponse;
  const host = await serve(t, async (req, res) => {
    assert.equal(req.headers.authorization, "Bearer ef_demo_secret");
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks).toString();

    if (req.url === "/api/v1/files" && req.method === "POST") {
      const payload = JSON.parse(raw);
      const id = payload.type === "image" ? ART_ID : MIX_ID;
      assert.ok(payload.expires_at);
      files.set(id, payload);
      return reply(res, { id, status: "created" }, 201);
    }
    const id = /^\/api\/v1\/files\/([^/]+)/.exec(req.url)?.[1];
    if (id && req.url.endsWith("/upload")) {
      if (req.method === "GET") return reply(res, { next_byte: 0 }, 202);
      assert.match(req.headers["content-range"], /^bytes=0-/);
      return reply(res, { id }, 201);
    }
    if (id) return reply(res, { id, status: "ready" });
    if (req.method === "POST" && req.url === "/api/v1/renders") {
      creates.push({ raw, key: req.headers["idempotency-key"] });
      return creates.length === 1
        ? reply(res, { error: "temporarily_unavailable" }, 503)
        : reply(res, { id: RENDER_ID, status: "created" }, 201);
    }
    if (req.url === `/api/v1/renders/${RENDER_ID}`) {
      return reply(res, {
        id: RENDER_ID,
        status: providerStatus,
        width: 720,
        height: 1280,
        duration_ms: 12000,
      });
    }
    if (req.url === `/api/v1/renders/${RENDER_ID}/progress`) {
      progressResponse = res.writeHead(200, {
        "Content-Type": "text/event-stream",
      });
      res.write(
        'event: size\ndata: {"size":10}\n\nevent: completion\ndata: {"count":4}\n\n',
      );
      return;
    }
    if (req.url === `/api/v1/renders/${RENDER_ID}.mp4`) {
      assert.equal(req.headers.range, "bytes=0-3");
      return res
        .writeHead(206, {
          "Content-Range": "bytes 0-3/16",
          "Content-Type": "video/mp4",
        })
        .end("test");
    }
    return reply(res, { error: "unhandled" }, 404);
  });

  const options = { ...dirs, host, apiKey: "ef_demo_secret" };
  const previousHandler = createApiHandler({
    ...options,
    pollIntervalMs: 1000,
  });
  const firstUrl = await serve(t, previousHandler);
  const payload = projectPayload();
  const created = await submit(firstUrl, payload);
  assert.equal(created.status, 202);
  assert.equal(created.data.status, "queued");
  const { id } = created.data;
  const path = "/api/renders/" + id;
  await until(
    async () => (await inspect(firstUrl + path)).data.status === "reconciling",
  );

  await previousHandler.close();
  const nextUrl = await serve(t, createApiHandler(options));
  const same = await submit(nextUrl, payload);
  assert.equal(same.data.id, id);
  await until(async () => {
    const { data } = await inspect(nextUrl + path);
    return data.status === "rendering" && data.progress === 0.4;
  });
  // The provider can send the final count while keeping its stream open.
  progressResponse.write('event: completion\ndata: {"count":6}\n\n');
  await until(async () => {
    const { data } = await inspect(nextUrl + path);
    return data.status === "rendering" && data.progress === 1;
  });
  providerStatus = "complete";
  const complete = await until(async () => {
    const { data } = await inspect(nextUrl + path);
    return data.status === "complete" && data;
  });
  assert.equal(complete.renderId, RENDER_ID);
  assert.equal(complete.progress, 1);
  assert.equal(complete.durationMs, 12000);
  assert.equal(creates.length, 2);
  assert.deepEqual(creates[0], creates[1]);
  assert.ok(creates[0].key);
  assert.equal(files.size, 2);
  const rendered = JSON.parse(creates[0].raw);
  assert.match(rendered.html, new RegExp(MIX_ID));
  assert.match(rendered.html, new RegExp(ART_ID));
  assert.match(rendered.html, /48000ms|48s/);
  assert.equal(rendered.duration_ms, 12000);

  const conflict = await submit(nextUrl, {
    ...payload,
    project: { ...payload.project, title: "Different" },
  });
  assert.equal(conflict.status, 409);
  const download = await fetch(nextUrl + complete.downloadUrl, {
    headers: { Range: "bytes=0-3" },
  });
  assert.equal(download.status, 206);
  assert.equal(download.headers.get("content-range"), "bytes 0-3/16");
  assert.equal(await download.text(), "test");

  providerStatus = "failed";
  const second = await submit(nextUrl, projectPayload("failed-request"));
  const secondPath = "/api/renders/" + second.data.id;
  await until(
    async () => (await inspect(nextUrl + secondPath)).data.status === "failed",
  );
  providerStatus = "complete";
  const retry = await inspect(nextUrl + secondPath + "/retry", {
    method: "POST",
  });
  assert.equal(retry.status, 202);
  assert.equal(retry.data.id, second.data.id);
  await until(
    async () =>
      (await inspect(nextUrl + secondPath)).data.status === "complete",
  );
  assert.equal(creates.length, 4);
  assert.notEqual(creates[2].key, creates[3].key);
  assert.equal(
    (await inspect(nextUrl + secondPath + "/retry", { method: "POST" })).status,
    409,
  );
});

test("the durable worker drains queued variants without client polling", async (t) => {
  const dirs = await directories(t);
  const submitted = [];
  const providerStates = new Map();
  let pendingReads = 0;
  const host = await serve(t, async (req, res) => {
    if (req.url === "/api/v1/files" && req.method === "POST") {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const { type } = JSON.parse(Buffer.concat(chunks).toString());
      return reply(
        res,
        { id: type === "image" ? ART_ID : MIX_ID, status: "ready" },
        201,
      );
    }
    const fileId = /^\/api\/v1\/files\/([^/]+)$/.exec(req.url)?.[1];
    if (fileId) return reply(res, { id: fileId, status: "ready" });
    if (req.url === "/api/v1/renders" && req.method === "POST") {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const { width, height } = JSON.parse(Buffer.concat(chunks).toString());
      const id = "render-" + (submitted.length + 1);
      submitted.push({ id, width, height });
      providerStates.set(id, id === "render-1" ? "rendering" : "complete");
      return reply(res, { id, status: "created" }, 201);
    }
    const renderId = /^\/api\/v1\/renders\/(render-\d+)$/.exec(req.url)?.[1];
    if (renderId) {
      const state = providerStates.get(renderId);
      if (renderId === "render-1" && state === "rendering") pendingReads++;
      return reply(res, { id: renderId, status: state });
    }
    if (req.url.endsWith("/progress")) {
      return res
        .writeHead(200, { "Content-Type": "text/event-stream" })
        .end("event: complete\ndata: {}\n\n");
    }
    return reply(res, {}, 404);
  });

  const options = {
    ...dirs,
    host,
    apiKey: "ef_demo_secret",
    queueConcurrency: 1,
  };
  const firstHandler = createApiHandler(options);
  const url = await serve(t, firstHandler);
  const portrait = await submit(url, projectPayload("batch-portrait"));
  const landscapePayload = projectPayload("batch-landscape");
  landscapePayload.project.format = "landscape";
  const landscape = await submit(url, landscapePayload);
  const squarePayload = projectPayload("batch-square");
  squarePayload.project.format = "square";
  const square = await submit(url, squarePayload);

  await until(() => pendingReads >= 2);
  assert.deepEqual(
    submitted.map(({ width, height }) => [width, height]),
    [[720, 1280]],
  );
  assert.equal(
    (await inspect(url + "/api/renders/" + landscape.data.id)).data.canCancel,
    true,
  );
  const canceled = await inspect(
    url + "/api/renders/" + square.data.id + "/cancel",
    { method: "POST" },
  );
  assert.equal(canceled.status, 200);
  assert.equal(canceled.data.status, "canceled");

  await firstHandler.close();
  const restarted = await serve(t, createApiHandler(options));
  const priorReads = pendingReads;
  await until(() => pendingReads > priorReads);
  assert.equal(submitted.length, 1);
  providerStates.set("render-1", "complete");
  await until(() => submitted.length === 2);
  const listing = await until(async () => {
    const { data } = await inspect(
      restarted + "/api/renders?projectId=demo-project",
    );
    return (
      data.jobs?.find((job) => job.id === landscape.data.id)?.status ===
        "complete" && data
    );
  });
  assert.deepEqual(
    submitted.map(({ width, height }) => [width, height]),
    [
      [720, 1280],
      [1280, 720],
    ],
  );
  assert.equal(
    listing.jobs.find((job) => job.id === portrait.data.id).status,
    "complete",
  );
  assert.equal(
    listing.jobs.find((job) => job.id === square.data.id).status,
    "canceled",
  );
  assert.ok(
    listing.jobs.every(
      (job) => !("project" in job) && !("payload" in job) && !("scope" in job),
    ),
  );
  assert.deepEqual(
    (await inspect(restarted + "/api/renders?projectId=another-project")).data
      .jobs,
    [],
  );
});

test("uploads retain media range support without enabling cloud", async (t) => {
  const app = await serve(
    t,
    createApiHandler({ ...(await directories(t)), apiKey: "" }),
  );
  assert.deepEqual((await inspect(app + "/api/config")).data, {
    cloudEnabled: false,
  });
  assert.equal((await submit(app, projectPayload())).status, 503);
  const unsupported = await inspect(app + "/api/assets", {
    method: "POST",
    headers: { "Content-Type": "text/html" },
    body: "not media",
  });
  assert.equal(unsupported.status, 415);
  const created = await inspect(app + "/api/assets", {
    method: "POST",
    headers: { "Content-Type": "audio/wav", "X-Filename": "a song.wav" },
    body: Buffer.from("0123456789"),
  });
  assert.equal(created.status, 201);
  assert.equal(created.data.kind, "audio");
  assert.equal(created.data.byteSize, 10);
  const suffix = await fetch(app + created.data.src, {
    headers: { Range: "bytes=-3" },
  });
  assert.equal(suffix.status, 206);
  assert.equal(suffix.headers.get("content-range"), "bytes 7-9/10");
  assert.equal(await suffix.text(), "789");
  const rejected = await fetch(app + created.data.src, {
    headers: { Range: "bytes=11-" },
  });
  assert.equal(rejected.status, 416);
  await rejected.body?.cancel();
});
