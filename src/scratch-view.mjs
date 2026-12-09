import { escape, formatTime, icon } from "./view.mjs";

export function createModes(active) {
  return `<div class="segmented create-modes" aria-label="Project source">
    <button type="button" class="${active === "library" ? "active" : ""}" data-create-mode="library" aria-pressed="${active === "library"}">Use a track</button>
    <button type="button" class="${active === "scratch" ? "active" : ""}" data-create-mode="scratch" aria-pressed="${active === "scratch"}">From scratch</button>
  </div>`;
}

export function scratchScreen(scratch, config, assets) {
  const audio = scratch.track ? assets[scratch.track.audioAssetId] : null;
  const art = scratch.artwork;
  const generating = scratch.pending !== null;
  const video = scratch.visualMode === "video";
  const mode = video ? "video" : "artwork";
  const available = video ? config.videoEnabled : config.artworkEnabled;
  const modeButton = (kind, label) =>
    `<button type="button" data-scratch-visual="${kind}" class="${scratch.visualMode === kind ? "active" : ""}" aria-pressed="${scratch.visualMode === kind}" ${generating ? "disabled" : ""}>${label}</button>`;
  return `<main class="common scratch-page">
    <div class="view-header"><div><h1>Create from scratch</h1><p>Make a new score and an opening shot, then bring them into Studio.</p></div></div>
    ${createModes("scratch")}
    <section class="panel scratch-title">
      <label>Project title <span class="field-optional">(optional until Studio)</span><input aria-label="New project title" data-scratch-field="title" value="${escape(scratch.title)}" maxlength="65" placeholder="Untitled Music Video"></label>
      <button type="button" class="primary" data-action="start-scratch-project" ${!audio || !art || generating ? "disabled" : ""}>${icon("panels-top-left")} Open in Studio</button>
    </section>
    <div class="scratch-grid">
      <form class="panel scratch-card" data-scratch-media="music">
        <div class="scratch-head"><span class="scratch-icon">${icon("audio-lines")}</span><h2>Score</h2></div>
        <label>Music prompt<textarea aria-label="Music prompt" data-scratch-field="musicPrompt" placeholder="Describe the sound, pace, and instrumentation" maxlength="1200" ${!config.musicEnabled ? "disabled" : ""} required>${escape(scratch.musicPrompt)}</textarea></label>
        <button class="secondary" ${generating || !config.musicEnabled ? "disabled" : ""}>${icon("sparkles")} ${scratch.pending === "music" ? "Generating & syncing score…" : audio ? "Generate another score" : "Generate score"}</button>
        ${
          audio
            ? `<div class="scratch-audio"><strong>${escape(scratch.track.title)}</strong><span>${formatTime(scratch.track.durationMs, false)}${scratch.track.lyrics?.length ? ` · ${scratch.track.lyrics.length} synced line${scratch.track.lyrics.length === 1 ? "" : "s"}` : ""}</span>
        <audio aria-label="Generated score" src="${escape(audio.src)}" controls preload="metadata"></audio></div>`
            : ""
        }
        ${!config.musicEnabled ? '<p class="assistant-hint">Score generation is unavailable on this server. Choose Use a track above to start from bundled audio.</p>' : ""}
      </form>
      <form class="panel scratch-card" data-scratch-media="${mode}">
        <div class="scratch-head"><span class="scratch-icon">${icon(video ? "film" : "image")}</span><h2>Opening shot</h2></div>
        <div class="segmented scratch-mode-switch" aria-label="Opening shot type">${modeButton("video", "Video")}${modeButton("image", "Image")}</div>
        <label>${video ? "Video" : "Image"} prompt<textarea aria-label="Opening ${video ? "video" : "image"} prompt" data-scratch-field="${video ? "videoPrompt" : "artworkPrompt"}" placeholder="${video ? "Describe the setting, action, and camera movement" : "Describe the first shot as a portrait image"}" maxlength="1200" ${!available ? "disabled" : ""} required>${escape(video ? scratch.videoPrompt : scratch.artworkPrompt)}</textarea></label>
        <button class="secondary" ${generating || !available ? "disabled" : ""}>${icon("sparkles")} ${scratch.pending === mode ? `Generating ${video ? "video" : "image"}…` : `Generate opening ${video ? "video" : "image"}`}</button>
        ${
          art?.kind === "video"
            ? `<video class="scratch-art" aria-label="Generated opening video" src="${escape(art.src)}" controls muted playsinline preload="metadata"></video>`
            : art
              ? `<img class="scratch-art" alt="Generated opening image" src="${escape(art.src)}">`
              : ""
        }
        ${!available ? `<p class="assistant-hint">${video ? "Video" : "Image"} generation is unavailable on this server.</p>` : ""}
      </form>
    </div>
    ${scratch.error ? `<p class="assistant-error" role="status">${escape(scratch.error)}</p>` : ""}
  </main>`;
}
