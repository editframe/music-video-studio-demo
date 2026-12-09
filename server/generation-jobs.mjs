import { createHash, randomUUID } from "node:crypto";
import {
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  AssistantError,
  requestJson,
  sameOrigin,
  sendJson,
  validateGenerationInput,
} from "./gemini.mjs";

const pathPattern = /^\/api\/generations(?:\/([a-f0-9]{64})(\/retry)?)?$/;
const jobFile = /^([a-f0-9]{64})\.json$/;
const identifier = /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,159}$/;
const projectIdentifier = /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,199}$/;
const roomIdentifier = /^[a-f0-9]{32}$/;
const attemptStem = /^[a-f0-9-]{36}$/;
const metadataSize = 24000;
const attemptOutputs = {
  artwork: { kind: "image", extensions: [".png", ".jpg", ".webp"] },
  music: { kind: "audio", extensions: [".mp3"] },
  video: { kind: "video", extensions: [".mp4"] },
};
const uncertainMessage =
  "The result did not arrive. Retrying starts another generation.";
const digest = (value) => createHash("sha256").update(value).digest("hex");
const timestamp = () => new Date().toISOString();
const record = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const failed = (job) => ["failed", "uncertain"].includes(job?.status);

function canonical(value, depth = 0) {
  if (depth > 16)
    throw new AssistantError(
      400,
      "Use a smaller generation target and baseline.",
    );
  if (Array.isArray(value))
    return (
      "[" + value.map((item) => canonical(item, depth + 1)).join(",") + "]"
    );
  if (record(value)) {
    return (
      "{" +
      Object.keys(value)
        .sort()
        .map(
          (key) => JSON.stringify(key) + ":" + canonical(value[key], depth + 1),
        )
        .join(",") +
      "}"
    );
  }
  if (typeof value === "number" && !Number.isFinite(value)) {
    throw new AssistantError(
      400,
      "Use finite generation target and baseline values.",
    );
  }
  return JSON.stringify(value);
}

function metadata(value, field) {
  if (value == null) return null;
  if (!record(value) || Buffer.byteLength(canonical(value)) > metadataSize) {
    throw new AssistantError(
      400,
      "Use a small generation " + field + " object.",
    );
  }
  return value;
}

function parseRequest(body) {
  const { requestId, projectId, roomId = null, kind } = body;
  if (typeof requestId !== "string" || !identifier.test(requestId)) {
    throw new AssistantError(400, "Provide a stable generation request ID.");
  }
  if (typeof projectId !== "string" || !projectIdentifier.test(projectId)) {
    throw new AssistantError(400, "Open a project before generating media.");
  }
  if (
    roomId !== null &&
    (typeof roomId !== "string" || !roomIdentifier.test(roomId))
  ) {
    throw new AssistantError(400, "Provide a valid shared room.");
  }
  const input = validateGenerationInput(kind, body);
  if (
    kind === "artwork" &&
    typeof body.title === "string" &&
    body.title.trim()
  ) {
    if (body.title.length > 120)
      throw new AssistantError(
        400,
        "Use up to 120 characters for an artwork title.",
      );
    input.title = body.title.trim();
  }
  return {
    requestId,
    projectId,
    roomId,
    kind,
    input,
    target: metadata(body.target, "target"),
    baseline: metadata(body.baseline, "baseline"),
  };
}

function view(job) {
  return {
    id: job.id,
    requestId: job.requestId,
    projectId: job.projectId,
    roomId: job.roomId,
    kind: job.kind,
    ...job.input,
    target: job.target,
    baseline: job.baseline,
    status: job.status,
    attempt: job.attempt,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    error: job.error ?? null,
    canRetry: failed(job),
    result: job.result ?? null,
  };
}

export function createGenerationHandler({
  dataDir,
  generate,
  enabled = true,
  queueConcurrency = 2,
}) {
  if (!Number.isSafeInteger(queueConcurrency) || queueConcurrency < 1) {
    throw new Error("Generation queue concurrency must be a positive integer.");
  }
  const directory = resolve(dataDir, "generations");
  const mediaDirectory = resolve(dataDir, "assets");
  const jobs = new Map();
  const changes = new Map();
  const workers = new Map();
  const stalled = new Set();
  const stop = new AbortController();
  const ready = restore();
  // Serving a route still reports a failed restore, without a detached rejection
  // taking down the unrelated editor or media routes during startup.
  void ready.then(pump, () => {});

  async function persist(job) {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const saved = { ...job, updatedAt: timestamp() };
    const path = join(directory, job.id + ".json");
    const temp = path + "." + randomUUID();
    try {
      await writeFile(temp, JSON.stringify(saved), {
        flag: "wx",
        mode: 0o600,
        flush: true,
      });
      await rename(temp, path);
    } finally {
      await rm(temp, { force: true });
    }
    jobs.set(saved.id, saved);
    return saved;
  }

  async function recoverAsset(job) {
    if (!attemptStem.test(job.assetStem ?? "")) return null;
    const { kind, extensions } = attemptOutputs[job.kind];
    for (const extension of extensions) {
      const id = job.assetStem + extension;
      try {
        const file = await stat(join(mediaDirectory, id));
        // Generated media becomes visible at this path only after an atomic
        // rename of a fully validated output owned by the persisted attempt.
        if (file.isFile() && file.size > 0) {
          return {
            source: "service",
            asset: {
              id,
              src: "/api/assets/" + id,
              name:
                job.kind === "artwork" ? "Generated artwork" : job.input.title,
              kind,
              byteSize: file.size,
            },
          };
        }
      } catch (error) {
        if (error?.code !== "ENOENT") throw error;
      }
    }
    return null;
  }

  async function restore() {
    let files;
    try {
      files = await readdir(directory);
    } catch (error) {
      if (error?.code === "ENOENT") return;
      throw error;
    }
    for (const file of files) {
      const id = jobFile.exec(file)?.[1];
      if (!id) continue;
      let job;
      try {
        job = JSON.parse(await readFile(join(directory, file), "utf8"));
      } catch (error) {
        if (error instanceof SyntaxError || error?.code === "ENOENT") continue;
        throw error;
      }
      if (job?.id !== id || !Object.hasOwn(attemptOutputs, job.kind)) continue;
      if (job.status !== "running") {
        jobs.set(id, job);
        continue;
      }
      const result = await recoverAsset(job);
      await persist(
        result
          ? { ...job, status: "complete", result }
          : { ...job, status: "uncertain", error: uncertainMessage },
      );
    }
  }

  async function exclusive(id, update) {
    const previous = changes.get(id) ?? Promise.resolve();
    const next = previous.catch(() => {}).then(update);
    changes.set(id, next);
    try {
      return await next;
    } finally {
      if (changes.get(id) === next) changes.delete(id);
    }
  }

  async function work(id) {
    const job = await exclusive(id, async () => {
      const current = jobs.get(id);
      if (stop.signal.aborted || current?.status !== "queued") return null;
      return persist({
        ...current,
        status: "running",
        assetStem: randomUUID(),
      });
    });
    if (!job) return;
    if (stop.signal.aborted) {
      await persist({ ...job, status: "queued", assetStem: undefined });
      return;
    }

    let result;
    try {
      result = await generate(job.kind, job.input, {
        assetStem: job.assetStem,
        signal: stop.signal,
      });
      if (!result?.asset?.id) {
        throw new AssistantError(
          502,
          "This generation did not return any media.",
        );
      }
    } catch (error) {
      if (stop.signal.aborted) return;
      const recovered = await recoverAsset(job);
      if (recovered) {
        await persist({ ...job, status: "complete", result: recovered });
        return;
      }
      const known = error instanceof AssistantError;
      await persist({
        ...job,
        status: known && error.uncertain ? "uncertain" : "failed",
        error:
          known && error.uncertain
            ? uncertainMessage
            : known
              ? error.message
              : "The studio could not finish this generation. Try again.",
      });
      return;
    }
    await persist({ ...job, status: "complete", result });
  }

  function pump() {
    if (stop.signal.aborted || !enabled || workers.size >= queueConcurrency)
      return;
    const candidates = [...jobs.values()]
      .filter(
        (job) =>
          job.status === "queued" &&
          !workers.has(job.id) &&
          !stalled.has(job.id),
      )
      .sort(
        (a, b) =>
          a.queuedAt.localeCompare(b.queuedAt) || a.id.localeCompare(b.id),
      );
    for (const job of candidates.slice(0, queueConcurrency - workers.size)) {
      const worker = work(job.id)
        .catch(() => {
          // The last atomic receipt remains recoverable by the next process.
          // Leaving this job out of the current pump avoids spinning on a full disk.
          stalled.add(job.id);
        })
        .finally(() => {
          workers.delete(job.id);
          pump();
        });
      workers.set(job.id, worker);
    }
  }

  async function submit(req, res) {
    const submission = parseRequest(await requestJson(req));
    const id = digest(submission.requestId);
    const fingerprint = digest(canonical(submission));
    const job = await exclusive(id, async () => {
      const existing = jobs.get(id);
      if (existing) {
        if (existing.fingerprint !== fingerprint) {
          throw new AssistantError(
            409,
            "This request ID already belongs to a different generation.",
          );
        }
        return existing;
      }
      if (!enabled)
        throw new AssistantError(
          503,
          "Media generation is unavailable on this server.",
        );
      const createdAt = timestamp();
      return persist({
        ...submission,
        id,
        fingerprint,
        status: "queued",
        attempt: 1,
        createdAt,
        queuedAt: createdAt,
      });
    });
    sendJson(res, 202, view(job));
    pump();
  }

  async function retry(id, res) {
    const job = await exclusive(id, async () => {
      const current = jobs.get(id);
      if (!current) throw new AssistantError(404, "Generation job not found.");
      if (!failed(current))
        throw new AssistantError(
          409,
          "Retry is available after a failed or interrupted generation.",
        );
      if (!enabled)
        throw new AssistantError(
          503,
          "Media generation is unavailable on this server.",
        );
      return persist({
        ...current,
        status: "queued",
        queuedAt: timestamp(),
        assetStem: undefined,
        error: null,
        attempt: current.attempt + 1,
      });
    });
    sendJson(res, 202, view(job));
    pump();
  }

  function list(res, params) {
    const projectId = params.get("projectId");
    const roomId = params.get("roomId");
    const limit = Number(params.get("limit") ?? 100);
    const offset = Number(params.get("offset") ?? 0);
    if (roomId !== null && !roomIdentifier.test(roomId)) {
      throw new AssistantError(400, "Provide a valid shared room.");
    }
    if (
      !Number.isSafeInteger(limit) ||
      limit < 1 ||
      limit > 100 ||
      !Number.isSafeInteger(offset) ||
      offset < 0
    ) {
      throw new AssistantError(
        400,
        "Use a limit from 1 to 100 and a nonnegative offset.",
      );
    }
    const rows = [...jobs.values()]
      .filter(
        (job) =>
          job.roomId === roomId &&
          (projectId === null || job.projectId === projectId),
      )
      .sort(
        (a, b) =>
          b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id),
      );
    sendJson(res, 200, {
      jobs: rows.slice(offset, offset + limit).map(view),
      total: rows.length,
    });
  }

  const handle = async function handleGeneration(req, res) {
    const url = new URL(req.url, "http://studio.local");
    if (
      url.pathname !== "/api/generations" &&
      !url.pathname.startsWith("/api/generations/")
    )
      return false;
    try {
      const match = pathPattern.exec(url.pathname);
      if (!match) throw new AssistantError(404, "Generation job not found.");
      if (!sameOrigin(req))
        throw new AssistantError(
          403,
          "Open Studio before accessing generation jobs.",
        );
      const [, id, action] = match;
      await ready;
      if (!id && req.method === "GET") list(res, url.searchParams);
      else if (!id && req.method === "POST") await submit(req, res);
      else if (action && req.method === "POST") await retry(id, res);
      else if (id && !action && req.method === "GET") {
        const job = jobs.get(id);
        if (!job) throw new AssistantError(404, "Generation job not found.");
        sendJson(res, 200, view(job));
      } else
        throw new AssistantError(
          405,
          "This generation request does not support that method.",
        );
    } catch (error) {
      const known = error instanceof AssistantError;
      sendJson(res, known ? error.status : 500, {
        error: known
          ? error.message
          : "The studio could not finish this generation request.",
      });
    }
    return true;
  };

  handle.close = async () => {
    stop.abort();
    await Promise.allSettled([ready, ...workers.values()]);
  };
  return handle;
}
