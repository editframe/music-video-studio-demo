import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { Readable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { basename } from "node:path";
import { EventSourceParserStream } from "eventsource-parser/stream";
import {
  Client,
  createFile,
  getFileDetail,
  getRenderInfo,
  uploadFile,
} from "@editframe/api";

const DAY_MS = 24 * 60 * 60 * 1000;
const UPSTREAM_TIMEOUT_MS = 30000;

/** These statuses can leave the provider accepting the request with no usable receipt. */
function submissionMayHaveSucceeded(status) {
  return status >= 500 || [408, 409, 425, 429].includes(status);
}

export class CloudSubmissionError extends Error {
  constructor(message, uncertain) {
    super(message);
    this.uncertain = uncertain;
  }
}

export function cloudExpiry() {
  return new Date(Date.now() + DAY_MS).toISOString();
}

async function checksum(path) {
  const hash = createHash("md5");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

export function createCloud({
  apiKey,
  host = "https://editframe.com",
  signal,
}) {
  const client = new Client(apiKey, host);
  const authenticatedFetch = client.authenticatedFetch;
  const deadline = (
    requestSignal = AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
  ) => (signal ? AbortSignal.any([signal, requestSignal]) : requestSignal);
  client.authenticatedFetch = (path, init = {}) =>
    authenticatedFetch(path, { ...init, signal: deadline(init.signal) });
  const scope = createHash("sha256")
    .update(JSON.stringify([new URL(host).origin, apiKey]))
    .digest("hex");

  return {
    scope,

    async previewManifest(fileId) {
      const response = await client.authenticatedFetch(
        `/api/v1/files/${encodeURIComponent(fileId)}/variants`,
        { redirect: "manual" },
      );
      await response.body?.cancel();
      if (response.status === 404 || response.status === 410)
        return { status: response.status };
      const target = URL.parse(response.headers.get("Location") ?? "");
      if (
        response.status !== 307 ||
        target?.origin !== new URL(host).origin ||
        target.username ||
        target.password ||
        target.pathname !== "/api/v1/variants" ||
        target.searchParams.getAll("playback_token").length !== 1 ||
        !target.searchParams.get("playback_token")
      ) {
        throw new Error("Editframe returned an invalid playback location.");
      }
      return { status: 307, location: target.href };
    },

    async hasFile(fileId) {
      const response = await client.authenticatedFetch(
        `/api/v1/files/${encodeURIComponent(fileId)}`,
      );
      await response.body?.cancel();
      if (response.status === 404 || response.status === 410) return false;
      if (response.ok) return true;
      throw new Error("Editframe could not verify the preview file.");
    },

    async stage({ path, kind, mimeType, size }, expiresAt = cloudExpiry()) {
      const type = kind === "image" ? "image" : "video";
      const file = await createFile(client, {
        filename: basename(path),
        type,
        byte_size: size,
        md5: await checksum(path),
        mime_type: mimeType,
        expires_at: expiresAt,
      });
      if (file.status !== "ready") {
        const stream = Readable.toWeb(createReadStream(path));
        await uploadFile(
          client,
          { id: file.id, byte_size: size, type },
          stream,
        ).whenUploaded();
      }
      const deadline = Date.now() + 120000;
      while (Date.now() < deadline) {
        const current = await getFileDetail(client, file.id);
        if (current.status === "ready") return file.id;
        if (current.status === "failed")
          throw new Error("Asset processing failed");
        await delay(1000, undefined, { signal });
      }
      throw new Error("Timed out waiting for asset processing");
    },

    async submit(key, payload) {
      let response;
      try {
        // The createRender helper does not expose request headers.
        response = await client.authenticatedFetch("/api/v1/renders", {
          method: "POST",
          headers: { "Idempotency-Key": key },
          body: JSON.stringify(payload),
        });
      } catch {
        throw new CloudSubmissionError(
          "Waiting to recover the cloud submission.",
          true,
        );
      }
      if (!response.ok) {
        await response.body?.cancel();
        if (submissionMayHaveSucceeded(response.status)) {
          throw new CloudSubmissionError(
            "Waiting to recover the cloud submission.",
            true,
          );
        }
        throw new CloudSubmissionError(
          `Editframe declined the render (HTTP ${response.status}).`,
          false,
        );
      }
      try {
        const receipt = await response.json();
        if (typeof receipt.id !== "string" || receipt.id.length === 0)
          throw new Error("Missing receipt");
        return receipt;
      } catch {
        throw new CloudSubmissionError(
          "Waiting to recover the cloud submission receipt.",
          true,
        );
      }
    },

    status(id) {
      return getRenderInfo(client, encodeURIComponent(id));
    },

    async progress(id, signal, onProgress) {
      const response = await client.authenticatedFetch(
        `/api/v1/renders/${encodeURIComponent(id)}/progress`,
        { headers: { Accept: "text/event-stream" }, signal },
      );
      if (!response.ok || !response.body) {
        await response.body?.cancel();
        return;
      }
      const events = response.body
        .pipeThrough(new TextDecoderStream())
        .pipeThrough(new EventSourceParserStream({ maxBufferSize: 16 * 1024 }));
      let size = 0;
      let completed = 0;
      for await (const { event, data } of events) {
        if (event === "complete" || event === "error") return;
        if (event === "size") {
          const value = JSON.parse(data).size;
          if (Number.isFinite(value) && value > 0) {
            size = value;
            onProgress(0);
          }
        } else if (event === "completion" && size > 0) {
          const count = Number(JSON.parse(data).count);
          if (Number.isFinite(count) && count >= 0) {
            completed += count;
            onProgress(completed / size);
            if (completed >= size) return;
          }
        } else if (event === "progress") {
          const value = JSON.parse(data).progress;
          if (Number.isFinite(value)) onProgress(value);
        }
      }
    },

    video(id, range) {
      return client.authenticatedFetch(
        `/api/v1/renders/${encodeURIComponent(id)}.mp4`,
        {
          headers: range ? { Range: range } : {},
        },
      );
    },
  };
}
