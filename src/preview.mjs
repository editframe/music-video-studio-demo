import {
  createRenderClone,
  renderTimegroupToVideo,
  unlockAudio,
} from "@editframe/elements";
import { buildComposition } from "./composition.mjs";
import { previewManifest } from "./preview-media.mjs";
import { createPreviewSeeks } from "./preview-seeks.mjs";

let previewCount = 0;
let previewRegistry;

export function mountPreview(host, project, resolveAsset, callbacks = {}) {
  previewCount += 1;
  const idPrefix = `studio-preview-${previewCount}`;
  const { html, width, height, durationMs, fps } = buildComposition(
    project,
    (id, role) => {
      const media = resolveAsset(id, role);
      if (!callbacks.jitPlayback || role !== "visual" || !media?.src)
        return media;
      const manifest = previewManifest(media.src);
      return manifest ? { ...media, previewManifest: manifest } : media;
    },
    { idPrefix },
  );
  const viewport = document.createElement("div");
  viewport.style.cssText =
    "position:relative;width:100%;height:100%;overflow:hidden";
  const configuration = document.createElement("ef-configuration");
  configuration.setAttribute("image-proxy", "none");
  // Edits rebuild the temporal tree. Keep the fetched media bytes for the new tree.
  previewRegistry ??= configuration.registry;
  configuration.useRegistry(previewRegistry);
  configuration.style.cssText = `position:absolute;width:${width}px;height:${height}px;transform-origin:top left`;
  configuration.innerHTML = html;
  const root = configuration.querySelector("ef-timegroup");
  const applyMuted = (muted) => {
    for (const audio of root.querySelectorAll("ef-audio")) {
      audio.muted = Boolean(muted);
      if (muted) audio.setAttribute("mute", "");
      else audio.removeAttribute("mute");
    }
  };
  if (callbacks.muted) applyMuted(true);
  viewport.append(configuration);
  host.replaceChildren(viewport);

  const lifetime = new AbortController();
  let destroyed = false;
  let tickId = null;
  let playGeneration = 0;
  const initialTime = Math.min(
    durationMs,
    Math.max(0, callbacks.initialTimeMs ?? 0),
  );
  let targetSeconds = initialTime / 1000;
  const clock = configuration.attachPlayback(root, { fps });
  const resize = new ResizeObserver(fit);
  resize.observe(viewport);
  fit();

  function fit() {
    const scale = Math.min(
      viewport.clientWidth / width,
      viewport.clientHeight / height,
    );
    if (!(scale > 0)) return;
    configuration.style.left = `${(viewport.clientWidth - width * scale) / 2}px`;
    configuration.style.top = `${(viewport.clientHeight - height * scale) / 2}px`;
    configuration.style.transform = `scale(${scale})`;
  }

  function report() {
    if (destroyed) return;
    const seconds = clock.playing ? clock.currentTime : targetSeconds;
    callbacks.onTimeUpdate?.({
      timeMs: Math.min(durationMs, Math.max(0, seconds * 1000)),
      durationMs,
      playing: clock.playing,
    });
  }

  function tick() {
    tickId = null;
    targetSeconds = clock.currentTime;
    report();
    if (!destroyed && clock.playing) tickId = requestAnimationFrame(tick);
  }

  function onError(event) {
    const error =
      event.error ??
      event.target?.error ??
      new Error("The preview could not load a media asset.");
    if (!destroyed) callbacks.onError?.(error);
  }

  async function presentFrame(time, settle) {
    targetSeconds = time;
    if (clock.playing) return clock.seek(time, { settle });
    // Consecutive pointer moves keep the same presentation signal, so the
    // current decoder can finish and catch up to the newest target.
    await root.seek(time, {
      reason: "scrub",
      settle,
      preferProxy: true,
      signal: lifetime.signal,
    });
  }

  configuration.addEventListener("error", onError, true);
  // Serialize initial frame presentation through `clock.sync()` so it aborts and
  // supersedes the `sync(0)` queued by `configuration.attachPlayback(root)`,
  // preventing `root.currentTime` from snapping back to 0 after timeline edits.
  const ready = clock.sync(initialTime / 1000).then(() => {
    targetSeconds = initialTime / 1000;
    report();
  });
  void ready.catch((error) => {
    if (!destroyed) callbacks.onError?.(error);
  });
  const seeks = createPreviewSeeks({
    ready,
    signal: lifetime.signal,
    present: presentFrame,
    onPresent: report,
  });

  async function warmNearbyShots() {
    const videos = Array.from(root.querySelectorAll("ef-video"));
    const active = Math.max(
      0,
      videos.findIndex((video) => !video.closest(".studio-scene")?.hidden),
    );
    const nearby = videos
      .map((video, index) => ({ video, distance: Math.abs(index - active) }))
      .filter(
        ({ video, distance }) => distance > 0 && video.hasAttribute("variants"),
      )
      .sort((a, b) => a.distance - b.distance)
      .slice(0, 6);
    for (const { video } of nearby) {
      if (destroyed) return;
      if (!video.closest(".studio-scene")?.hidden) continue;
      await video.waitForReadyState(1).catch(() => {});
      if (destroyed) return;
      if (video.closest(".studio-scene")?.hidden)
        await video.warmScrubProxy().catch(() => {});
    }
  }

  void ready.then(warmNearbyShots).catch(() => {});

  function pause() {
    if (destroyed) return;
    playGeneration += 1;
    // A paused preview can still be decoding a requested frame.
    const wasPlaying = clock.playing || tickId !== null;
    if (clock.playing) {
      clock.pause();
      targetSeconds = clock.currentTime;
    }
    if (tickId !== null) cancelAnimationFrame(tickId);
    tickId = null;
    if (wasPlaying) report();
  }

  return {
    ready,
    durationMs,
    enableAudio: unlockAudio,
    async seek(relativeMs, { settle = true } = {}) {
      if (!Number.isFinite(relativeMs)) return;
      const time = Math.min(durationMs, Math.max(0, relativeMs)) / 1000;
      await seeks.request(time, settle);
    },
    async play() {
      if (destroyed) return;
      // Resume the audio context inside the original user gesture.
      unlockAudio();
      const generation = ++playGeneration;
      await ready;
      await seeks.pending();
      if (destroyed || clock.playing || generation !== playGeneration) return;
      const startFrom = Math.min(durationMs / 1000, Math.max(0, targetSeconds));
      const withinLastFrame = startFrom >= durationMs / 1000 - 1 / fps;
      if (withinLastFrame) {
        targetSeconds = 0;
        await seeks.request(0, true);
      } else if (Math.abs(clock.currentTime - startFrom) > 0.01) {
        await seeks.request(startFrom, true);
      }
      if (destroyed || clock.playing || generation !== playGeneration) return;
      clock.play();
      tick();
    },
    pause,
    setLoop(value) {
      if (!destroyed) clock.loop = Boolean(value);
    },
    setMuted(value) {
      if (!destroyed) applyMuted(value);
    },
    destroy() {
      if (destroyed) return;
      pause();
      destroyed = true;
      lifetime.abort();
      clock.detach();
      resize.disconnect();
      configuration.removeEventListener("error", onError, true);
      viewport.remove();
    },
  };
}

// The editor decodes lightweight copies. Export captures the same edit with
// its original media in a separate offscreen tree.
export async function renderStudioVideo(
  project,
  resolveAsset,
  { onProgress, signal },
) {
  const { html, width, height, fps } = buildComposition(project, resolveAsset, {
    idPrefix: "studio-export",
  });
  const original = document.createElement("template");
  original.innerHTML = html;
  const configuration = document.createElement("ef-configuration");
  configuration.setAttribute("image-proxy", "none");
  const { clone, dispose } = await createRenderClone(
    original.content.firstElementChild,
    {
      width,
      height,
      signal,
      configurationSource: configuration,
      isolateMedia: true,
    },
  );
  try {
    const { buffer, mimeType } = await renderTimegroupToVideo(clone, {
      width,
      height,
      fps,
      videoCodec: "avc",
      includeAudio: true,
      progressPreviewInterval: 0,
      onProgress,
      signal,
    });
    if (!buffer) throw new Error("The browser did not return an MP4.");
    return new Blob([buffer], { type: mimeType || "video/mp4" });
  } finally {
    dispose();
  }
}
