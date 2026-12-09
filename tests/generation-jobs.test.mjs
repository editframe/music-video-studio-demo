import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { createGenerationHandler } from "../server/generation-jobs.mjs";

const roomId = "a".repeat(32);

function fixture(overrides = {}) {
  return {
    requestId: randomUUID(),
    projectId: "greenhouse",
    roomId,
    kind: "video",
    prompt: "A camera moves over the last light in the greenhouse.",
    title: "Over the glass",
    format: "portrait",
    durationSeconds: 8,
    target: { kind: "scene", id: "shot-4" },
    baseline: {
      assetId: "previous.mp4",
      timing: { startMs: 9000, endMs: 12000 },
    },
    ...overrides,
  };
}

function asset(stem, extension = ".mp4") {
  const id = stem + extension;
  return {
    source: "service",
    asset: {
      id,
      src: "/api/assets/" + id,
      kind: "video",
      name: "Over the glass",
      byteSize: 4,
    },
  };
}

function gate() {
  let release;
  const wait = new Promise((resolve) => {
    release = resolve;
  });
  return { wait, release };
}

async function start(dataDir, generate, enabled = true) {
  const route = createGenerationHandler({
    dataDir,
    generate,
    enabled,
    queueConcurrency: 1,
  });
  const server = createServer((req, res) => {
    void route(req, res).then((handled) => {
      if (!handled) res.writeHead(404).end();
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = "http://127.0.0.1:" + server.address().port;
  return {
    request(path = "", options) {
      return fetch(origin + "/api/generations" + path, options);
    },
    async close() {
      await route.close();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

function submit(server, input) {
  return server.request("", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
}

async function when(server, id, status) {
  for (let i = 0; i < 100; i += 1) {
    const response = await server.request("/" + id);
    assert.equal(response.status, 200);
    const job = await response.json();
    if (job.status === status) return job;
    await sleep(10);
  }
  assert.fail("Generation did not reach " + status);
}

test(
  "submitting is asynchronous and an exact replay reattaches without a second generation",
  { timeout: 5000 },
  async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "studio-generation-"));
    const started = gate();
    const finish = gate();
    const input = fixture();
    let count = 0;
    const server = await start(dataDir, async (kind, body, { assetStem }) => {
      count++;
      assert.equal(kind, input.kind);
      assert.equal(body.prompt, input.prompt);
      assert.equal(body.durationSeconds, input.durationSeconds);
      started.release();
      await finish.wait;
      return asset(assetStem);
    });
    try {
      const response = await submit(server, input);
      assert.equal(response.status, 202);
      const saved = await response.json();
      assert.equal(saved.status, "queued");
      await started.wait;
      const replay = await submit(server, structuredClone(input));
      assert.equal(replay.status, 202);
      assert.equal((await replay.json()).id, saved.id);
      const changed = await submit(server, {
        ...input,
        target: { kind: "scene", id: "other" },
      });
      assert.equal(changed.status, 409);
      const list = await (
        await server.request("?projectId=greenhouse&roomId=" + roomId)
      ).json();
      assert.equal(list.jobs.length, 1);
      assert.deepEqual(list.jobs[0].baseline, input.baseline);
      assert.deepEqual(list.jobs[0].target, input.target);
      assert.equal(
        (await (await server.request("?projectId=greenhouse")).json()).total,
        0,
      );
      finish.release();
      const done = await when(server, saved.id, "complete");
      assert.equal(done.result.asset.kind, "video");
      assert.equal(count, 1);
      assert.equal(
        (await (await server.request("?roomId=" + roomId)).json()).jobs[0]
          .status,
        "complete",
      );
    } finally {
      finish.release();
      await server.close();
      await rm(dataDir, { recursive: true, force: true });
    }
  },
);

test("confirmed failure can retry the frozen request while endpoint errors stay provider-neutral", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "studio-generation-"));
  const input = fixture({
    kind: "artwork",
    title: undefined,
    durationSeconds: undefined,
  });
  const runs = [];
  const server = await start(dataDir, async (kind, body, { assetStem }) => {
    runs.push({ kind, body, assetStem });
    if (runs.length === 1)
      throw new Error("A private provider error with key=secret");
    return {
      ...asset(assetStem, ".png"),
      asset: { ...asset(assetStem, ".png").asset, kind: "image" },
    };
  });
  try {
    const bad = await submit(server, fixture({ durationSeconds: 39 }));
    assert.equal(bad.status, 400);
    const created = await submit(server, input);
    assert.equal(created.status, 202);
    const { id } = await created.json();
    const failed = await when(server, id, "failed");
    assert.equal(failed.canRetry, true);
    assert.doesNotMatch(failed.error, /secret|provider/i);
    const retried = await server.request("/" + id + "/retry", {
      method: "POST",
    });
    assert.equal(retried.status, 202);
    const complete = await when(server, id, "complete");
    assert.equal(complete.attempt, 2);
    assert.equal(complete.result.asset.kind, "image");
    assert.deepEqual(runs[0].body, runs[1].body);
    assert.notEqual(runs[0].assetStem, runs[1].assetStem);
    assert.deepEqual(complete.baseline, input.baseline);
  } finally {
    await server.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test(
  "restart resumes queued requests and marks an interrupted attempt uncertain",
  { timeout: 5000 },
  async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "studio-generation-"));
    const started = gate();
    let server = await start(dataDir, (_kind, _body, { signal }) => {
      started.release();
      return new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), {
          once: true,
        });
      });
    });
    try {
      const first = await (
        await submit(server, fixture({ title: "Interrupted" }))
      ).json();
      await started.wait;
      const second = await (
        await submit(server, fixture({ title: "Waiting" }))
      ).json();
      assert.equal(second.status, "queued");
      await server.close();
      const restored = [];
      server = await start(dataDir, async (_kind, body, { assetStem }) => {
        restored.push(body.title);
        return asset(assetStem);
      });
      const interrupted = await when(server, first.id, "uncertain");
      assert.equal(interrupted.canRetry, true);
      await when(server, second.id, "complete");
      assert.deepEqual(restored, ["Waiting"]);
    } finally {
      await server.close();
      await rm(dataDir, { recursive: true, force: true });
    }
  },
);

test(
  "restart reattaches media already written by the interrupted attempt",
  { timeout: 5000 },
  async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "studio-generation-"));
    const written = gate();
    let output;
    let server = await start(
      dataDir,
      async (_kind, _body, { assetStem, signal }) => {
        const directory = join(dataDir, "assets");
        await mkdir(directory, { recursive: true });
        output = asset(assetStem).asset;
        await writeFile(join(directory, output.id), "clip");
        written.release();
        return new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason), {
            once: true,
          });
        });
      },
    );
    try {
      const { id } = await (await submit(server, fixture())).json();
      await written.wait;
      await server.close();
      let called = false;
      server = await start(dataDir, async () => {
        called = true;
      });
      const complete = await when(server, id, "complete");
      assert.equal(complete.result.asset.id, output.id);
      assert.equal(
        await readFile(join(dataDir, "assets", output.id), "utf8"),
        "clip",
      );
      assert.equal(called, false);
    } finally {
      await server.close();
      await rm(dataDir, { recursive: true, force: true });
    }
  },
);
