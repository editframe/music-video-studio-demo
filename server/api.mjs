import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import {
  mkdir,
  readFile,
  readdir,
  realpath,
  rename,
  stat,
  writeFile,
} from "node:fs/promises";
import { basename, extname, join, resolve, sep } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { setTimeout as delay } from "node:timers/promises";
import {
  buildComposition,
  collectCompositionAssets,
} from "../src/composition.mjs";
import { previewManifest } from "../src/preview-media.mjs";
import { cloudExpiry, createCloud } from "./cloud.mjs";

const JSON_LIMIT = 128 * 1024;
const VIDEO_LIMIT = 40 * 1024 * 1024;
const IMAGE_LIMIT = 12 * 1024 * 1024;
const INPUT_TYPES = new Map([
  ["audio/mpeg", ["audio", ".mp3"]],
  ["audio/wav", ["audio", ".wav"]],
  ["audio/x-wav", ["audio", ".wav"]],
  ["audio/mp4", ["audio", ".m4a"]],
  ["audio/ogg", ["audio", ".ogg"]],
  ["audio/flac", ["audio", ".flac"]],
  ["image/jpeg", ["image", ".jpg"]],
  ["image/png", ["image", ".png"]],
  ["image/webp", ["image", ".webp"]],
  ["video/mp4", ["video", ".mp4"]],
  ["video/webm", ["video", ".webm"]],
  ["video/quicktime", ["video", ".mov"]],
]);
const TYPES_BY_EXTENSION = new Map(
  [...INPUT_TYPES].map(([mimeType, [kind, extension]]) => [
    extension,
    { mimeType: mimeType === "audio/x-wav" ? "audio/wav" : mimeType, kind },
  ]),
);
TYPES_BY_EXTENSION.set(".jpeg", TYPES_BY_EXTENSION.get(".jpg"));
const UPLOAD_PATH = /^\/api\/assets\/([a-f0-9-]{36}\.[a-z0-9]+)$/;
const FIXTURE_PATH = /^\/media\/([a-zA-Z0-9][a-zA-Z0-9_.-]{0,139})$/;
const JOB_PATH = /^\/api\/renders\/([a-f0-9]{64})(\/(video|retry|cancel))?$/;
const JOB_FILE = /^([a-f0-9]{64})\.json$/;
const CLOUD_FILE_ID = /^[a-f0-9-]{36}$/;
const PREVIEW_FILE_RETENTION_MS = 29 * 86400000;
const VIDEO_HEADERS = [
  "accept-ranges",
  "content-range",
  "content-length",
  "content-type",
];

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function json(res, code, value) {
  res.writeHead(code, {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
  });
  res.end(JSON.stringify(value));
}

function limitMessage(limit) {
  if (limit === IMAGE_LIMIT) return "Choose an image under 12 MB.";
  if (limit === VIDEO_LIMIT)
    return "Choose an audio or video file under 40 MB.";
  return "This request is too large.";
}

async function readBody(req, limit) {
  const declaredLength = Number(req.headers["content-length"]);
  if (declaredLength > limit) throw new HttpError(413, limitMessage(limit));
  // Preserve the response socket when rejecting oversized streamed uploads.
  const chunks = [];
  let total = 0;
  for await (const incoming of req.iterator({ destroyOnReturn: false })) {
    total += incoming.length;
    if (total > limit) {
      req.resume();
      throw new HttpError(413, limitMessage(limit));
    }
    chunks.push(incoming);
  }
  return Buffer.concat(chunks, total);
}

function sameOriginMutation(req) {
  if (req.headers["sec-fetch-site"] === "cross-site") return false;
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

function isRecord(value) {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

async function getPayload(req) {
  if (req.headers["content-type"]?.split(";")[0] !== "application/json") {
    throw new HttpError(415, "Send a JSON project.");
  }
  let data;
  try {
    data = JSON.parse((await readBody(req, JSON_LIMIT)).toString());
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(400, "This render request is not valid JSON.");
  }
  if (
    !isRecord(data?.project) ||
    !isRecord(data?.assets) ||
    typeof data.requestId !== "string" ||
    !/^[a-zA-Z0-9_:\-.]{1,160}$/.test(data.requestId)
  ) {
    throw new HttpError(
      400,
      "Provide a project, its media, and a stable request ID.",
    );
  }
  return {
    project: data.project,
    assets: data.assets,
    requestId: data.requestId,
  };
}

const digest = (source) => createHash("sha256").update(source).digest("hex");

function stableJson(value) {
  if (Array.isArray(value)) return "[" + value.map(stableJson).join(",") + "]";
  if (!isRecord(value)) return JSON.stringify(value);
  return (
    "{" +
    Object.keys(value)
      .sort()
      .map((key) => JSON.stringify(key) + ":" + stableJson(value[key]))
      .join(",") +
    "}"
  );
}

function validateAssets(project, assets) {
  try {
    return collectCompositionAssets(project).map(({ assetId, kind: role }) => {
      const asset = Object.hasOwn(assets, assetId)
        ? assets[assetId]
        : undefined;
      const validSource =
        typeof asset?.src === "string" &&
        (FIXTURE_PATH.test(asset.src) || UPLOAD_PATH.test(asset.src));
      const type =
        validSource && TYPES_BY_EXTENSION.get(extname(asset.src).toLowerCase());
      if (
        !type ||
        asset.kind !== type.kind ||
        (role === "audio" ? asset.kind !== "audio" : asset.kind === "audio")
      ) {
        throw new HttpError(
          400,
          "Add a supported local asset for each track and shot.",
        );
      }
      return { assetId, src: asset.src, ...type };
    });
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(400, "The project media references are not valid.");
  }
}

function composition(project, assets) {
  try {
    const byId = new Map(assets.map((asset) => [asset.assetId, asset]));
    return buildComposition(project, (id) => byId.get(id));
  } catch {
    throw new HttpError(
      400,
      "The saved project could not be turned into a composition. Check its timing and media.",
    );
  }
}

function terminal(job) {
  return ["complete", "failed", "canceled"].includes(job?.status);
}

function waiting(job) {
  return job.status === "queued" && !job.payload && !job.renderId;
}

function summary(job) {
  return {
    id: job.id,
    scope: job.scope,
    projectId: job.project.id ?? null,
    title:
      typeof job.project.title === "string"
        ? job.project.title.slice(0, 120)
        : "",
    format:
      job.width === job.height
        ? "square"
        : job.width > job.height
          ? "landscape"
          : "portrait",
    status: job.status,
    width: job.width,
    height: job.height,
    durationMs: job.durationMs,
    fps: job.fps,
    renderId: job.renderId ?? null,
    error: job.error ?? null,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    queuedAt: job.queuedAt ?? job.createdAt,
    attempt: job.attempt,
    canCancel: waiting(job),
    canRetry: job.status === "failed",
  };
}

function mediaRange(header, size) {
  if (!header) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header);
  if (!match || (!match[1] && !match[2])) return false;
  if (!match[1]) {
    const suffix = Number(match[2]);
    return suffix > 0 ? [Math.max(0, size - suffix), size - 1] : false;
  }
  const start = Number(match[1]);
  const end = match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
  return Number.isSafeInteger(start) && start <= end ? [start, end] : false;
}

async function sendAsset(req, res, path, mimeType, size) {
  const range = mediaRange(req.headers.range, size);
  const headers = {
    "Accept-Ranges": "bytes",
    "Content-Type": mimeType,
    "X-Content-Type-Options": "nosniff",
  };
  if (range === false) {
    res
      .writeHead(416, { ...headers, "Content-Range": `bytes */${size}` })
      .end();
    return;
  }
  const [start, end] = range ?? [0, size - 1];
  headers["Content-Length"] = end - start + 1;
  if (range) headers["Content-Range"] = `bytes ${start}-${end}/${size}`;
  res.writeHead(range ? 206 : 200, headers);
  if (req.method === "HEAD") res.end();
  else await pipeline(createReadStream(path, { start, end }), res);
}

export function createApiHandler({
  dataDir,
  assetRoot,
  apiKey = process.env.EDITFRAME_API_KEY || process.env.EDITFRAME_TOKEN,
  host = process.env.EDITFRAME_HOST,
  pollIntervalMs = 1500,
  queueConcurrency = 2,
}) {
  if (!Number.isSafeInteger(queueConcurrency) || queueConcurrency < 1) {
    throw new Error("Render queue concurrency must be a positive integer.");
  }
  if (!Number.isFinite(pollIntervalMs) || pollIntervalMs < 1) {
    throw new Error("Render poll interval must be positive.");
  }
  const stop = new AbortController();
  const cloud = apiKey?.trim()
    ? createCloud({ apiKey: apiKey.trim(), host, signal: stop.signal })
    : null;
  const jobsDir = resolve(dataDir, "renders");
  const mediaDir = resolve(dataDir, "assets");
  const previewFilesDir = resolve(dataDir, "preview-files");
  const fixtureDir = resolve(assetRoot, "media");
  const pending = new Map();
  const index = new Map();
  const workers = new Map();
  const lastPercent = new Map();
  const streams = new Map();
  const jobPath = (id) => join(jobsDir, id + ".json");
  const ready = restoreIndex();

  async function load(id) {
    try {
      return JSON.parse(await readFile(jobPath(id), "utf8"));
    } catch (error) {
      if (error?.code === "ENOENT") return null;
      throw error;
    }
  }

  async function restoreIndex() {
    let filenames;
    try {
      filenames = await readdir(jobsDir);
    } catch (error) {
      if (error?.code === "ENOENT") return;
      throw error;
    }
    for (const filename of filenames) {
      const id = JOB_FILE.exec(filename)?.[1];
      if (!id) continue;
      try {
        const job = await load(id);
        if (!job || job.id !== id) continue;
        // The pre-queue demo receipts did not carry timestamps.
        job.createdAt ??= (await stat(jobPath(id))).mtime.toISOString();
        job.updatedAt ??= job.createdAt;
        index.set(id, summary(job));
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
        // A bad receipt should remain on disk and not hold up unrelated renders.
      }
    }
  }

  async function save(job) {
    await mkdir(jobsDir, { recursive: true, mode: 0o700 });
    job.updatedAt = new Date().toISOString();
    job.createdAt ??= index.get(job.id)?.createdAt ?? job.updatedAt;
    const path = jobPath(job.id);
    const temp = path + "." + randomUUID();
    await writeFile(temp, JSON.stringify(job), { flag: "wx", mode: 0o600 });
    await rename(temp, path);
    index.set(job.id, summary(job));
  }

  async function exclusive(id, task) {
    const previous = pending.get(id) ?? Promise.resolve();
    const next = previous.catch(() => {}).then(task);
    pending.set(id, next);
    try {
      return await next;
    } finally {
      if (pending.get(id) === next) pending.delete(id);
    }
  }

  async function localAsset(src) {
    const imported = UPLOAD_PATH.exec(src);
    const fixture = FIXTURE_PATH.exec(src);
    const root = imported ? mediaDir : fixtureDir;
    const safeName = imported?.[1] ?? fixture?.[1];
    const type =
      safeName && TYPES_BY_EXTENSION.get(extname(safeName).toLowerCase());
    if (!type) throw new HttpError(404, "Media file not found.");
    try {
      const [realRoot, path] = await Promise.all([
        realpath(root),
        realpath(join(root, safeName)),
      ]);
      if (!path.startsWith(realRoot + sep))
        throw new Error("Outside media directory");
      const info = await stat(path);
      if (!info.isFile() || info.size < 1)
        throw new Error("Invalid media file");
      return {
        path,
        size: info.size,
        ...type,
      };
    } catch {
      throw new HttpError(404, "Media file not found.");
    }
  }

  async function locatePreview(req, res, searchParams) {
    if (!req.studioIdentity || req.headers["sec-fetch-site"] === "cross-site") {
      throw new HttpError(403, "Sign in to use cloud preview.");
    }
    if (!cloud) throw new HttpError(404, "Cloud preview is unavailable.");
    const [src, extra] = searchParams.getAll("src");
    if (extra !== undefined || !previewManifest(src)) {
      throw new HttpError(404, "Media file not found.");
    }
    const asset = await localAsset(src);
    if (asset.kind !== "video")
      throw new HttpError(404, "Media file not found.");
    const hash = createHash("sha256").update(cloud.scope + "\0" + src + "\0");
    for await (const chunk of createReadStream(asset.path)) hash.update(chunk);
    const key = hash.digest("hex");
    const receipt = join(previewFilesDir, key + ".file-id");
    const location = await exclusive("preview:" + key, async () => {
      const saved = await readFile(receipt, "utf8").catch((error) => {
        if (error?.code === "ENOENT") return "";
        throw error;
      });
      if (CLOUD_FILE_ID.test(saved)) {
        const existing = await cloud.previewManifest(saved);
        if (existing.location) return existing.location;
        if (existing.status === 404 && (await cloud.hasFile(saved))) return null;
      }
      const expiresAt = new Date(
        Date.now() + PREVIEW_FILE_RETENTION_MS,
      ).toISOString();
      const fileId = await cloud.stage(asset, expiresAt);
      await mkdir(previewFilesDir, { recursive: true, mode: 0o700 });
      const temp = receipt + "." + randomUUID();
      await writeFile(temp, fileId, { flag: "wx", mode: 0o600, flush: true });
      await rename(temp, receipt);
      return (await cloud.previewManifest(fileId)).location;
    });
    if (!location) throw new HttpError(404, "Cloud preview is unavailable.");
    res
      .writeHead(307, {
        Location: location,
        "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer",
      })
      .end();
  }

  async function uploadAsset(req, res) {
    const mimeType = req.headers["content-type"]?.split(";")[0]?.toLowerCase();
    const type = INPUT_TYPES.get(mimeType);
    if (!type)
      throw new HttpError(
        415,
        "Choose a supported audio, image, or video file.",
      );
    const [kind, extension] = type;
    const bytes = await readBody(
      req,
      kind === "image" ? IMAGE_LIMIT : VIDEO_LIMIT,
    );
    if (!bytes.length) throw new HttpError(400, "The uploaded file was empty.");
    await mkdir(mediaDir, { recursive: true, mode: 0o700 });
    const id = randomUUID() + extension;
    await writeFile(join(mediaDir, id), bytes, { flag: "wx", mode: 0o600 });
    const name =
      basename(req.headers["x-filename"] ?? id)
        .replace(/[\x00-\x1f\x7f]/g, "")
        .slice(0, 160) || id;
    json(res, 201, {
      id,
      src: "/api/assets/" + id,
      kind,
      name,
      byteSize: bytes.length,
    });
  }

  function view(job) {
    const { scope, queuedAt, ...visible } = job;
    return {
      ...visible,
      progress:
        job.status === "complete" ? 1 : (lastPercent.get(job.renderId) ?? null),
      downloadUrl:
        job.status === "complete" ? `/api/renders/${job.id}/video` : null,
    };
  }

  function trackProgress(renderId) {
    if (streams.has(renderId)) return;
    const progress = new AbortController();
    streams.set(renderId, progress);
    // Status polling remains authoritative when progress is unavailable.
    void cloud
      .progress(renderId, progress.signal, (value) => {
        if (progress.signal.aborted) return;
        lastPercent.set(
          renderId,
          Math.min(1, Math.max(lastPercent.get(renderId) ?? 0, value)),
        );
      })
      .catch(() => {});
  }

  function stopProgress(renderId) {
    streams.get(renderId)?.abort();
    streams.delete(renderId);
    lastPercent.delete(renderId);
  }

  async function prepare(job) {
    const fileIds = new Map(Object.entries(job.files));
    for (const asset of job.assets) {
      stop.signal.throwIfAborted();
      if (fileIds.has(asset.assetId)) continue;
      const fileId = await cloud.stage(await localAsset(asset.src));
      fileIds.set(asset.assetId, fileId);
      job.files = Object.fromEntries(fileIds);
      await save(job);
    }
    stop.signal.throwIfAborted();
    const { html, width, height, durationMs, fps } = composition(
      job.project,
      job.assets.map((asset) => ({
        assetId: asset.assetId,
        fileId: fileIds.get(asset.assetId),
        kind: asset.kind,
      })),
    );
    job.payload = {
      html,
      width,
      height,
      fps,
      duration_ms: durationMs,
      output: {
        container: "mp4",
        video: { codec: "h264" },
        audio: { codec: "aac" },
      },
      metadata: { studio_request_id: job.id },
      expires_at: cloudExpiry(),
    };
    job.status = "submitting";
    await save(job);
  }

  async function check(id) {
    const job = await exclusive(id, async () => {
      const saved = await load(id);
      if (
        !saved ||
        terminal(saved) ||
        saved.scope !== cloud.scope ||
        stop.signal.aborted
      )
        return null;
      if (waiting(saved)) {
        saved.status = "preparing";
        await save(saved);
      }
      return saved;
    });
    if (!job || stop.signal.aborted) return;
    if (!job.payload) {
      try {
        await prepare(job);
      } catch {
        if (stop.signal.aborted) return;
        job.status = "failed";
        job.error =
          "Editframe could not prepare the project media. Check the source files and retry.";
        await save(job);
        return;
      }
    }
    if (stop.signal.aborted) return;
    if (!job.renderId) {
      try {
        const receipt = await cloud.submit(
          `studio-${id}-${job.attempt}`,
          job.payload,
        );
        job.renderId = receipt.id;
        job.status = "queued";
        job.error = null;
        await save(job);
      } catch (error) {
        // A lost response leaves the exact payload and key available for reconciliation.
        if (stop.signal.aborted) return;
        job.status = error.uncertain === false ? "failed" : "reconciling";
        job.error =
          error.uncertain === false
            ? error.message
            : "Waiting to recover the cloud submission.";
        await save(job);
        return;
      }
    }

    if (stop.signal.aborted) return;
    const provider = await cloud.status(job.renderId).catch(() => null);
    if (provider?.id !== job.renderId) return;
    const nextStatus = {
      complete: "complete",
      failed: "failed",
      rendering: "rendering",
      recovering: "rendering",
      pending: "queued",
      queued: "queued",
      created: "queued",
    }[provider.status];
    if (!nextStatus) return;
    if (job.status !== nextStatus) {
      job.status = nextStatus;
      job.error =
        nextStatus === "failed"
          ? "The Editframe render failed. Retry to start a new attempt."
          : null;
      if (nextStatus === "complete") {
        job.width = provider.width ?? job.width;
        job.height = provider.height ?? job.height;
        job.durationMs = provider.duration_ms ?? job.durationMs;
        job.fps = provider.fps ?? job.fps;
      }
      await save(job);
    }
    if (terminal(job)) stopProgress(job.renderId);
    else trackProgress(job.renderId);
  }

  async function work(id) {
    let reconciliations = 0;
    while (!stop.signal.aborted && !terminal(index.get(id))) {
      try {
        await check(id);
      } catch {
        // Resume from the last durable state after a failed local write.
      }
      const job = index.get(id);
      if (!job || terminal(job) || stop.signal.aborted) return;
      reconciliations =
        job.status === "reconciling" ? Math.min(5, reconciliations + 1) : 0;
      try {
        await delay(
          Math.min(30000, pollIntervalMs * 2 ** reconciliations),
          undefined,
          {
            signal: stop.signal,
            ref: false,
          },
        );
      } catch {
        return;
      }
    }
  }

  function pump() {
    if (!cloud || stop.signal.aborted || workers.size >= queueConcurrency)
      return;
    const candidates = [...index.values()]
      .filter(
        (job) =>
          job.scope === cloud.scope && !terminal(job) && !workers.has(job.id),
      )
      // Jobs interrupted after they started keep priority over new queue entries.
      .sort(
        (a, b) =>
          Number(a.canCancel) - Number(b.canCancel) ||
          a.queuedAt.localeCompare(b.queuedAt),
      );
    for (const job of candidates.slice(0, queueConcurrency - workers.size)) {
      const worker = work(job.id).finally(() => {
        workers.delete(job.id);
        pump();
      });
      workers.set(job.id, worker);
    }
  }

  function checkScope(job) {
    if (!job) throw new HttpError(404, "Render not found.");
    if (!cloud || job.scope !== cloud.scope) {
      throw new HttpError(
        503,
        "This job requires its original Editframe account configuration.",
      );
    }
  }

  async function submit(req, res) {
    if (!cloud)
      throw new HttpError(
        503,
        "Configure a server-side Editframe API key to render in the cloud.",
      );
    const { requestId, project, assets } = await getPayload(req);
    const media = validateAssets(project, assets);
    const metadata = composition(project, media);
    const id = digest(requestId);
    const snapshot = digest(stableJson({ project, media }));
    const job = await exclusive(id, async () => {
      const previous = await load(id);
      if (previous) {
        checkScope(previous);
        if (previous.snapshot !== snapshot)
          throw new HttpError(
            409,
            "This request ID already belongs to a different revision.",
          );
        return previous;
      }
      const ready = {
        id,
        scope: cloud.scope,
        snapshot,
        attempt: 1,
        status: "queued",
        project,
        assets: media,
        files: Object.create(null),
        width: metadata.width,
        height: metadata.height,
        durationMs: metadata.durationMs,
        fps: metadata.fps,
      };
      await save(ready);
      return ready;
    });
    json(res, 202, view(index.get(job.id)));
    pump();
  }

  async function retry(id, res) {
    const job = await exclusive(id, async () => {
      const saved = await load(id);
      checkScope(saved);
      if (saved.status !== "failed")
        throw new HttpError(
          409,
          "Retry is available after a confirmed failure.",
        );
      const reset = {
        ...saved,
        files: Object.create(null),
        payload: undefined,
        renderId: undefined,
        error: null,
        status: "queued",
        queuedAt: new Date().toISOString(),
        attempt: saved.attempt + 1,
      };
      await save(reset);
      return reset;
    });
    json(res, 202, view(index.get(job.id)));
    pump();
  }

  async function cancel(id, res) {
    await exclusive(id, async () => {
      const saved = await load(id);
      checkScope(saved);
      if (saved.status === "canceled") return;
      if (!waiting(saved))
        throw new HttpError(409, "Only waiting renders can be canceled.");
      saved.status = "canceled";
      await save(saved);
    });
    json(res, 200, view(index.get(id)));
  }

  function list(res, searchParams) {
    const projectId = searchParams.get("projectId");
    const limit = Number(searchParams.get("limit") ?? 100);
    const offset = Number(searchParams.get("offset") ?? 0);
    if (
      !Number.isSafeInteger(limit) ||
      limit < 1 ||
      limit > 100 ||
      !Number.isSafeInteger(offset) ||
      offset < 0
    ) {
      throw new HttpError(
        400,
        "Use a limit from 1 to 100 and a nonnegative offset.",
      );
    }
    const rows = [...index.values()]
      .filter(
        (job) =>
          job.scope === cloud?.scope &&
          (projectId === null || job.projectId === projectId),
      )
      .sort(
        (a, b) =>
          b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id),
      );
    json(res, 200, {
      jobs: rows.slice(offset, offset + limit).map(view),
      total: rows.length,
    });
  }

  async function video(req, res, job) {
    if (job.status !== "complete" || !job.renderId) {
      throw new HttpError(
        409,
        "This video is available when the render completes.",
      );
    }
    const range = req.headers.range;
    if (range && !/^bytes=(\d+-\d*|-\d+)$/.test(range)) {
      throw new HttpError(416, "Request a single byte range.");
    }
    const upstream = await cloud.video(job.renderId, range).catch(() => null);
    if (!upstream || ![200, 206, 416].includes(upstream.status)) {
      await upstream?.body?.cancel();
      throw new HttpError(
        502,
        "The rendered video is temporarily unavailable.",
      );
    }
    const headers = {
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, no-store",
    };
    for (const header of VIDEO_HEADERS) {
      const value = upstream.headers.get(header);
      if (value != null) headers[header] = value;
    }
    headers["content-type"] = "video/mp4";
    res.writeHead(upstream.status, headers);
    if (!upstream.body) res.end();
    else await pipeline(Readable.fromWeb(upstream.body), res);
  }

  async function handle(req, res) {
    const { pathname, searchParams } = new URL(req.url, "http://localhost");
    if (!pathname.startsWith("/api/")) return false;
    try {
      await ready;
      if (req.method === "POST" && stop.signal.aborted) {
        throw new HttpError(503, "The studio server is shutting down.");
      }
      if (req.method === "POST" && !sameOriginMutation(req)) {
        throw new HttpError(
          403,
          "Open Studio before submitting an upload or render.",
        );
      }
      if (pathname === "/api/config" && req.method === "GET") {
        json(res, 200, { cloudEnabled: !!cloud });
      } else if (pathname === "/api/media-preview" && req.method === "GET") {
        await locatePreview(req, res, searchParams);
      } else if (pathname === "/api/assets" && req.method === "POST") {
        await uploadAsset(req, res);
      } else if (
        UPLOAD_PATH.test(pathname) &&
        ["GET", "HEAD"].includes(req.method)
      ) {
        const asset = await localAsset(pathname);
        await sendAsset(req, res, asset.path, asset.mimeType, asset.size);
      } else if (pathname === "/api/renders" && req.method === "POST") {
        await submit(req, res);
      } else if (pathname === "/api/renders" && req.method === "GET") {
        list(res, searchParams);
      } else {
        const match = JOB_PATH.exec(pathname);
        if (!match) throw new HttpError(404, "API route not found.");
        const [, id, , action] = match;
        if (action === "retry" && req.method === "POST") {
          await retry(id, res);
        } else if (action === "cancel" && req.method === "POST") {
          await cancel(id, res);
        } else {
          if (req.method !== "GET" || (action && action !== "video"))
            throw new HttpError(405, "Method unavailable.");
          const job = index.get(id);
          checkScope(job);
          if (action === "video") await video(req, res, job);
          else json(res, 200, view(job));
        }
      }
    } catch (error) {
      if (res.headersSent) {
        if (!res.destroyed) res.destroy();
      } else {
        const status = error instanceof HttpError ? error.status : 500;
        json(res, status, {
          error:
            status < 500 || error instanceof HttpError
              ? error.message
              : "The studio server could not complete this request.",
        });
      }
    }
    return true;
  }

  // Recover interrupted jobs on boot without waiting for a request.
  void ready.then(pump, () => {});
  handle.jitPlayback = Boolean(cloud);
  handle.resolveAudioTrack = async (id) => {
    const uploaded = `/api/assets/${id}`;
    const source = UPLOAD_PATH.test(uploaded) ? uploaded : `/media/${id}`;
    const asset = await localAsset(source).catch((error) => {
      if (error instanceof HttpError && error.status === 404) return null;
      throw error;
    });
    return asset?.kind === "audio" ? asset : null;
  };
  handle.close = async () => {
    stop.abort();
    for (const id of streams.keys()) stopProgress(id);
    await Promise.allSettled([ready, ...workers.values()]);
  };
  return handle;
}
