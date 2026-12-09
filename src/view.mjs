import { art, clamp, formats, styles } from "./studio.mjs";
import { lyricLayerId, readLayer } from "./layers.mjs";

export const escape = (value) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
export const icon = (name) =>
  `<i data-lucide="${name}" aria-hidden="true"></i>`;
export const formatTime = (ms, precise = true) => {
  const signed = ms < 0 ? "-" : "";
  const centiseconds = Math.round(Math.abs(ms) / 10);
  const minutes = Math.floor(centiseconds / 6000);
  const seconds = String(Math.floor(centiseconds / 100) % 60).padStart(2, "0");
  return `${signed}${String(minutes).padStart(2, "0")}:${seconds}${precise ? "." + String(centiseconds % 100).padStart(2, "0") : ""}`;
};
export const iconButton = (action, glyph, label, extra = "") =>
  `<button type="button" class="icon-btn" data-action="${action}" aria-label="${label}" title="${label}" ${extra}>${icon(glyph)}</button>`;
const selected = (actual, expected) => (actual === expected ? " selected" : "");
const visualPoster = (asset) =>
  asset?.kind === "image" ? asset.src : asset?.posterSrc;

export function meter(peaks, limit = 126, interpolate = false) {
  if (!peaks.length) return "";
  const bars = interpolate ? limit : Math.min(peaks.length, limit);
  return `<span class="meter" aria-hidden="true">${Array.from(
    { length: bars },
    (_, i) => {
      const position = (i * (peaks.length - 1)) / Math.max(bars - 1, 1);
      const index = Math.floor(position);
      const fraction = position - index;
      const peak =
        peaks[index] +
        ((peaks[index + 1] ?? peaks[index]) - peaks[index]) * fraction;
      return `<i style="--peak:${Math.round(clamp(Number(peak) || 0, 0.06, 1) * 100)}%"></i>`;
    },
  ).join("")}</span>`;
}

export function projectBar(
  project,
  track,
  undoCount,
  redoCount,
  cover,
  sharing = {},
) {
  const lengthSeconds = (
    (project.range.endMs - project.range.startMs) /
    1000
  ).toFixed(1);
  const themeLabel =
    sharing.workspaceTheme === "teal"
      ? "Switch to Violet theme"
      : "Switch to Teal theme";
  const allProjects = sharing.projects ?? [];
  const switcher =
    sharing.guest || allProjects.length === 0
      ? ""
      : `<details class="project-switcher">
          <summary class="icon-btn project-switcher-btn" aria-label="Switch project" title="Switch or duplicate project">${icon("chevron-down")}</summary>
          <div class="project-switcher-menu" role="menu">
            <div class="switcher-section-label">Projects</div>
            ${allProjects
              .map(
                (item) =>
                  `<button type="button" role="menuitem" class="switcher-item ${item.id === project.id ? "active" : ""}" data-project="${escape(item.id)}">
                    <span><strong>${escape(item.title)}</strong><small>${((item.range.endMs - item.range.startMs) / 1000).toFixed(1)} s · ${item.shots.length} scenes</small></span>
                    ${item.id === project.id ? icon("check") : ""}
                  </button>`,
              )
              .join("")}
            <div class="switcher-divider"></div>
            <button type="button" role="menuitem" class="switcher-item" data-action="duplicate-project">${icon("copy")} <span>Duplicate current cut</span></button>
            <button type="button" role="menuitem" class="switcher-item" data-nav="create">${icon("plus")} <span>New project…</span></button>
            <button type="button" role="menuitem" class="switcher-item" data-nav="library">${icon("folders")} <span>All projects &amp; tracks…</span></button>
          </div>
        </details>`;
  return `<div class="project-bar">
    <div class="project-title">
      <img class="project-cover" src="${escape(cover)}" alt="">
      <div class="project-meta-block">
        <div class="project-name-row">
          <input class="project-name" data-field="project-title" value="${escape(project.title)}" aria-label="Project title" maxlength="65" ${sharing.readOnly ? "readonly" : ""}>
          ${switcher}
        </div>
        <p>${escape(track.title)} · ${lengthSeconds} s</p>
      </div>
    </div>
    <div class="project-options">
      ${
        sharing.readOnly
          ? ""
          : `<div class="undo control-row">
        ${iconButton("undo", "undo-2", "Undo (Ctrl+Z)", undoCount ? "" : "disabled")}
        ${iconButton("redo", "redo-2", "Redo (Ctrl+Y)", redoCount ? "" : "disabled")}
      </div>`
      }
      <select data-field="format" aria-label="Preview aspect ratio" ${sharing.readOnly ? "disabled" : ""}>
        ${Object.entries(formats)
          .map(
            ([key, format]) =>
              `<option value="${key}"${selected(key, project.format)}>${format.label}</option>`,
          )
          .join("")}
      </select>
      ${iconButton("copy-link", "link-2", "Copy link to this view and timestamp")}
      <button class="secondary share-trigger" data-action="share" aria-label="${sharing.guest ? "Room participants" : "Share project"}">
        ${icon("users")} <span>${sharing.guest ? "People" : sharing.active ? escape(sharing.label || "Shared") : "Share"}</span>
      </button>
      ${iconButton("toggle-theme", "palette", themeLabel)}
      ${
        sharing.guest
          ? ""
          : `<button class="subtle job-count" data-action="jobs" aria-label="Project jobs">${icon("layers-3")}<span class="desktop-only">Jobs</span><span data-queue-count>${sharing.jobCount || ""}</span></button>`
      }
      ${
        sharing.readOnly
          ? ""
          : `<button class="primary" data-action="export">${icon("upload")} Export</button>`
      }
    </div>
  </div>`;
}

export function header(
  view,
  jobCount,
  { guest, readOnly, workspaceTheme } = {},
) {
  const themeLabel =
    workspaceTheme === "teal"
      ? "Switch to Violet theme"
      : "Switch to Teal theme";
  if (guest) {
    return `<header class="app-header studio-header guest-header">
      <span class="brand"><span class="mark">${icon("audio-lines")}</span><span class="brand-name">Music Video Studio</span></span>
      <div id="project-bar" class="header-project-slot"></div>
      <div class="toolbar guest-badge-slot"><span class="guest-role">${icon(readOnly ? "eye" : "pencil")} Guest ${readOnly ? "viewer" : "editor"}</span></div>
    </header>`;
  }
  const tab = (key, name, glyph) =>
    `<button data-nav="${key}" class="${view === key ? "active" : ""}" ${view === key ? 'aria-current="page"' : ""}>${icon(glyph)}${name}</button>`;
  if (view === "studio") {
    return `<header class="app-header studio-header">
      <div class="header-left">
        <button class="brand" data-nav="studio" aria-label="Music Video Studio">
          <span class="mark">${icon("audio-lines")}</span><span class="brand-name">Studio</span>
        </button>
        <nav class="navigate" aria-label="Workspace">
          ${tab("create", "Create", "sparkles")}${tab("studio", "Studio", "panels-top-left")}${tab("library", "Library", "folders")}
        </nav>
      </div>
      <div id="project-bar" class="header-project-slot"></div>
    </header>`;
  }
  return `<header class="app-header">
    <button class="brand" data-nav="studio" aria-label="Music Video Studio">
      <span class="mark">${icon("audio-lines")}</span><span class="brand-name">Music Video Studio</span>
    </button>
    <nav class="navigate" aria-label="Workspace">
      ${tab("create", "Create", "sparkles")}${tab("studio", "Studio", "panels-top-left")}${tab("library", "Library", "folders")}
    </nav>
    <div class="toolbar">
      ${iconButton("toggle-theme", "palette", themeLabel)}
      <button class="subtle job-count" data-action="jobs" aria-label="Project jobs">${icon("layers-3")}<span class="desktop-only">Jobs</span><span data-queue-count>${jobCount || ""}</span></button>
      <button class="secondary" data-nav="studio">${icon("panels-top-left")} Open Studio</button>
    </div>
  </header>`;
}

export function editorShell(
  savedProject,
  cover,
  track,
  undo,
  redo,
  access,
  { previewMuted = false, timeMs = 0 } = {},
) {
  const totalMs = savedProject.range.endMs - savedProject.range.startMs;
  return `<main class="workspace${access?.readOnly ? " workspace-readonly" : ""}">
    <div id="watch-review" hidden></div>
    <div class="editor-grid">
      <section class="panel preview-panel" aria-label="Video preview">
        <div class="panel-header">
          <h2>Preview</h2>
          <div class="preview-audition-bar" id="preview-audition" hidden>
            <span id="preview-audition-label"></span>
            <button type="button" class="subtle audition-exit" data-action="clear-audition">${icon("x")} Stop audition</button>
          </div>
          <span class="preview-detail" id="preview-detail"></span>
        </div>
        <div class="stage" data-drop-zone="preview">
          <div class="preview-frame" id="preview-frame">
            <img class="preview-placeholder" id="preview-placeholder" src="${escape(cover)}" alt="">
            <div id="preview-mount"></div>
            <div id="canvas-selection"></div>
          </div>
          <p class="preview-alert" id="preview-alert" role="status" hidden></p>
        </div>
        <div class="transport">
          <div class="clock"><output id="play-time">${formatTime(timeMs)}</output> / <span id="total-time">${formatTime(totalMs)}</span></div>
          <div class="actions">
            ${iconButton("skip-start", "skip-back", "Start of video")}
            <button data-action="play" class="icon-btn play" id="play-button" aria-label="Play (Space)" title="Play (Space)">${icon("play")}</button>
            ${iconButton("skip-end", "skip-forward", "End of video")}
          </div>
          <div class="right">
            ${iconButton("mute", previewMuted ? "volume-x" : "volume-2", previewMuted ? "Unmute preview" : "Mute preview", `aria-pressed="${previewMuted}"`)}
            ${iconButton("loop", "repeat-2", "Loop preview", 'aria-pressed="false"')}
            ${iconButton("expand", "maximize", "Full-screen preview")}
          </div>
        </div>
      </section>
      <section class="panel timeline-panel" id="timeline-panel" aria-label="Timeline"></section>
      <section class="panel media-panel" id="media-panel" aria-label="Media" data-drop-zone="library"></section>
      <section class="panel inspector-panel" id="inspector-panel" aria-label="Inspector"></section>
    </div>
  </main>`;
}

export function mediaPanel(
  mediaTab,
  tracks,
  assets,
  project,
  trackCover,
  { guest, readOnly, canGenerateClip = false, selectedSceneName = null } = {},
) {
  const visualEntries = Object.entries(assets).filter(
    ([, a]) => a.kind !== "audio",
  );
  const usedCounts = new Map();
  for (const shot of project.shots ?? []) {
    usedCounts.set(shot.assetId, (usedCounts.get(shot.assetId) ?? 0) + 1);
  }
  const choice = (id, label, count) =>
    `<button type="button" data-media-tab="${id}" class="${mediaTab === id ? "active" : ""}" aria-pressed="${mediaTab === id}">${label} <span class="tab-count">${count}</span></button>`;
  const rows =
    mediaTab === "tracks"
      ? tracks.map((t) => {
          const isCurrent = t.id === project.trackId;
          return `<div class="media-row ${isCurrent ? "current" : ""}">
            <button type="button" class="media-item ${isCurrent ? "current" : ""}" data-track="${escape(t.id)}" data-draggable-asset="${escape(t.audioAssetId)}" draggable="${!readOnly}" ${readOnly ? "disabled" : `title="${isCurrent ? "Current master audio — click to inspect excerpt" : "Use as master audio in this project"}"`}>
              ${!readOnly ? `<span class="drag-grip" aria-hidden="true">${icon("grip-vertical")}</span>` : ""}
              <img src="${escape(trackCover(t))}" alt="">
              <span class="text"><strong>${escape(t.title)}</strong>
              <small>${formatTime(t.durationMs, false)}${t.bpm ? " · " + Number(t.bpm) + " BPM" : ""}${isCurrent ? " · Active song" : ""}</small></span>
              ${isCurrent ? icon("audio-lines") : ""}
            </button>
            ${
              !guest && !readOnly && !isCurrent
                ? `<button type="button" class="icon-btn media-quick" data-new-track="${escape(t.id)}" aria-label="Start new project with ${escape(t.title)}" title="Start new project with ${escape(t.title)}">${icon("folders")}</button>`
                : ""
            }
          </div>`;
        })
      : visualEntries.map(([assetId, a]) => {
          const poster = visualPoster(a);
          const type = a.kind === "image" ? "Artwork" : "Video";
          const length = Number.isFinite(a.durationMs)
            ? ` · ${formatTime(a.durationMs, false)}`
            : "";
          const used = usedCounts.get(assetId) ?? 0;
          const usedBadge = used ? ` · In cut${used > 1 ? ` ×${used}` : ""}` : "";
          const clickHint = selectedSceneName
            ? `Replace footage in "${selectedSceneName}" (or drag to timeline)`
            : "Drag onto timeline to insert, replace, or append (click to append)";
          return `<div class="media-row clip-row">
            <button type="button" class="media-item clip-item" data-visual="${escape(assetId)}" data-draggable-asset="${escape(assetId)}" draggable="${!readOnly}" ${readOnly ? "disabled" : `title="${escape(clickHint)}"`}>
              ${!readOnly ? `<span class="drag-grip" aria-hidden="true">${icon("grip-vertical")}</span>` : ""}
              ${poster ? `<img src="${escape(poster)}" alt="">` : `<span data-video-placeholder>${icon("film")}</span>`}
              <span class="text"><strong>${escape(a.name)}</strong><small>${type}${length}${usedBadge}</small></span>
            </button>
            ${
              readOnly
                ? ""
                : `<div class="media-actions">
              <button type="button" class="subtle clip-quick-btn" data-insert-visual="${escape(assetId)}" aria-label="Insert ${escape(a.name)} at playhead" title="Insert at playhead">+ Insert</button>
              <button type="button" class="subtle clip-quick-btn" data-append-visual="${escape(assetId)}" aria-label="Append ${escape(a.name)} at end" title="Append after last scene">Append</button>
            </div>`
            }
          </div>`;
        });
  const hint = readOnly
    ? ""
    : mediaTab === "tracks"
      ? `<p class="bin-hint">Click a track to swap master audio, or drag onto the Master lane.</p>`
      : `<p class="bin-hint">${selectedSceneName ? `Drag to timeline seams to insert, or click a clip to replace <strong>${escape(selectedSceneName)}</strong>.` : "Drag clips onto timeline seams to insert, center to replace, or end to append."}</p>`;
  return `<div class="panel-header"><h2>Media</h2><div class="control-row">
      ${guest || readOnly ? "" : `<button type="button" class="subtle bin-gen-btn" data-action="generate-timeline-clip" ${canGenerateClip ? 'title="Generate a new AI video clip"' : 'disabled title="Video generation is unavailable on this server."'}>${icon("sparkles")} Generate</button>`}
      ${guest || readOnly ? "" : iconButton("import", "upload", "Import files")}
    </div></div>
    <div class="segmented media-tabs" role="group" aria-label="Media type">${choice("visuals", "Clips", visualEntries.length)}${choice("tracks", "Music", tracks.length)}</div>
    ${hint}
    <div class="panel-scroll media-list">${rows.join("")}</div>
    ${guest || readOnly ? "" : `<div class="import-area"><button type="button" class="secondary" data-action="import">${icon("upload")} Import video, image, or audio</button></div>`}`;
}

function segment(key, options, value) {
  return `<div class="segmented">${options.map(([id, name]) => `<button type="button" class="${id === value ? "active" : ""}" data-look="${key}" data-value="${id}" aria-pressed="${id === value}">${name}</button>`).join("")}</div>`;
}

export function cueIndices(project) {
  return project.lyrics
    .map((cue, index) => ({ ...cue, index }))
    .filter(
      (cue) =>
        cue.endMs > project.range.startMs && cue.startMs < project.range.endMs,
    );
}

export function selectionButton(kind, id, label, active = false, extra = "") {
  return `<button type="button" data-select-kind="${kind}" data-select-id="${escape(id)}" aria-pressed="${active}" ${extra}>${escape(label)}</button>`;
}

function propertyGroup(glyph, title, body, action = "") {
  return `<section class="property-group">
    <div class="property-group-title"><h3>${icon(glyph)} ${title}</h3>${action}</div>${body}
  </section>`;
}

function propertyNumber(label, unit, binding, value, bounds = "") {
  return `<label class="property-number"><span>${label}</span><span class="property-value">
    <input type="number" ${binding} ${bounds} value="${value}"><span aria-hidden="true">${unit}</span>
  </span></label>`;
}

function visibilitySwitch(title, binding, enabled) {
  return `<label class="property-switch"><span>${title}</span><input type="checkbox" role="switch" ${binding}${enabled ? " checked" : ""}><span class="switch-track" aria-hidden="true"></span></label>`;
}

function anchorChoices(binding, value, inherit = false) {
  const options = [
    ...(inherit ? [["", "Default", "rotate-ccw"]] : []),
    ["top", "Top", "align-vertical-justify-start"],
    ["center", "Center", "align-vertical-justify-center"],
    ["bottom", "Bottom", "align-vertical-justify-end"],
  ];
  return `<fieldset class="anchor-field"><legend>Vertical anchor</legend>
    <div class="anchor-choices">${options
      .map(
        ([id, label, glyph]) => `<label class="anchor-choice">
      <input type="radio" name="vertical-anchor" ${binding} value="${id}"${id === value ? " checked" : ""}>
      <span>${icon(glyph)}${label}</span>
    </label>`,
      )
      .join("")}</div></fieldset>`;
}

function layerFields(project, id, { timing = false } = {}) {
  const layer = readLayer(project, id);
  if (!layer) return "";
  const overrides = project.layers?.[id] ?? {};
  const hasAppearance = [
    "x",
    "y",
    "position",
    "scale",
    "color",
    "enabled",
  ].some((key) => Object.hasOwn(overrides, key));
  const reset = hasAppearance
    ? iconButton("reset-layer", "rotate-ccw", "Reset appearance")
    : "";
  const bound = (prop, caption, limit = "") =>
    propertyNumber(
      caption,
      "%",
      `data-layer-field="${prop}"`,
      Math.round(layer[prop] * 100),
      limit,
    );
  const span = (key, label) =>
    propertyNumber(
      label,
      "s",
      `data-layer-field="${key}"`,
      layer[key] / 1000,
      "step=.01 min=0",
    );
  const customY = Object.hasOwn(overrides, "y");
  const activeAnchor = customY ? "__custom__" : (overrides.position ?? "");
  return `${timing ? propertyGroup("timer", "Timing", `<div class="property-values pair">${span("startMs", "In")}${span("endMs", "Out")}</div>`) : ""}
    ${propertyGroup(
      "move",
      "Placement",
      `
      <div class="property-values">
        ${bound("x", "X", "step=1 min=0 max=100")}
        ${bound("y", "Y", "step=1 min=0 max=100")}
        ${bound("scale", "Scale", "step=1 min=50 max=200")}
      </div>
      ${anchorChoices('data-layer-field="position"', activeAnchor, true)}
      <div class="property-row">
        <label class="property-color"><span>Color</span><span class="property-color-value">
          <input type="color" aria-label="Layer color" data-layer-field="color" value="${escape(layer.color)}">
          <code>${escape(layer.color.toUpperCase())}</code>
        </span></label>
      </div>
      ${visibilitySwitch("Visible in video", 'data-layer-field="enabled"', layer.enabled)}
      <p class="property-origin">${hasAppearance ? (customY ? "Custom canvas position" : "Layer overrides") : "Inherits project defaults"}</p>
    `,
      reset,
    )}`;
}

function sceneProperties(
  project,
  target,
  assets,
  guest,
  videoEnabled = true,
) {
  const shot = target.object;
  const asset = assets[shot.assetId] ?? art[shot.assetId];
  const position = project.shots.indexOf(shot);
  const poster = visualPoster(asset);
  const video = asset?.kind === "video";
  const maximumSourceStart = Number.isFinite(asset?.durationMs)
    ? Math.max(0, (asset.durationMs - (shot.endMs - shot.startMs)) / 1000)
    : null;
  const sceneName = `<label class="source-select"><span>Name</span><input aria-label="Scene name" data-field="shot-name" maxlength="80" value="${escape(shot.name)}"></label>`;
  const footage = `<label class="source-select"><span>Footage</span><select aria-label="Scene footage" data-field="shot-asset">
    ${Object.entries(assets)
      .filter(([, a]) => a.kind !== "audio")
      .map(
        ([id, a]) =>
          `<option value="${escape(id)}"${selected(id, shot.assetId)}>${escape(a.name)}</option>`,
      )
      .join("")}
  </select></label>`;
  const sources = video
    ? propertyNumber(
        "Source in",
        "s",
        'aria-label="Source in seconds" data-field="shot-source"',
        (shot.sourceStartMs ?? 0) / 1000,
        `step=".01" min="0" ${maximumSourceStart == null ? "" : `max="${maximumSourceStart}"`}`,
      )
    : "";
  const motion = [
    ["still", "Still", "square"],
    ["push", "Push in", "focus"],
    ["pull", "Pull out", "expand"],
    ["pan", "Pan", "move-horizontal"],
  ];
  return `<div class="source-monitor">
    <img class="source-picture" data-inspector-poster data-asset-id="${escape(shot.assetId)}" alt="" ${poster ? `src="${escape(poster)}"` : "hidden"}>
    <div class="source-empty" data-inspector-poster-placeholder${poster ? " hidden" : ""}>${icon(video ? "film" : "image")}</div>
    <div class="source-caption"><span>${video ? "Video" : "Artwork"}</span>${asset?.durationMs ? `<time>${formatTime(asset.durationMs)}</time>` : ""}</div>
  </div>
  <dl class="source-timecode" aria-label="Scene sequence timing">
    ${[
      ["In", target.startMs],
      ["Out", target.endMs],
      ["Length", target.endMs - target.startMs],
    ]
      .map(
        ([label, value]) =>
          `<div><dt>${label}</dt><dd>${formatTime(value)}</dd></div>`,
      )
      .join("")}
  </dl>
  ${propertyGroup(
    "film",
    "Source",
    `
    ${sceneName}${footage}${sources}
    ${
      guest
        ? ""
        : `<button type="button" class="take-shortcut" data-action="generate-scene-take" ${videoEnabled ? "" : 'disabled title="Video generation is unavailable on this server."'}>${icon("sparkles")} Generate a take ${icon("arrow-up-right")}</button>
        ${videoEnabled ? "" : '<p class="property-origin">Video generation is unavailable on this server.</p>'}`
    }
  `,
  )}
  ${propertyGroup(
    "aperture",
    "Motion",
    `<div class="motion-choices" role="group" aria-label="Scene motion">
    ${motion
      .map(
        ([id, label, glyph]) => `<label class="motion-choice">
      <input type="radio" name="scene-motion" data-field="shot-motion" value="${id}"${id === shot.motion ? " checked" : ""}>
      <span>${icon(glyph)}${label}</span>
    </label>`,
      )
      .join("")}</div>`,
  )}
  <div class="property-actions"><div class="control-row">
    ${iconButton("shot-earlier", "arrow-left", "Move scene earlier", position === 0 ? "disabled" : "")}
    ${iconButton("shot-later", "arrow-right", "Move scene later", position === project.shots.length - 1 ? "disabled" : "")}
    ${iconButton("duplicate-shot", "copy", "Duplicate scene (Ctrl+D)")}</div>
    ${iconButton("remove-shot", "trash-2", "Delete scene (Delete)", project.shots.length <= 1 ? "disabled" : "")}
  </div>`;
}

function lyricProperties(project, target) {
  const cues = cueIndices(project);
  const index = cues.findIndex((cue) => cue.index === target.cueIndex);
  const arrow = (cue, glyph, label) =>
    `<button type="button" class="icon-btn" aria-label="${label}" title="${label}" ${cue ? `data-cue="${cue.index}"` : "disabled"}>${icon(glyph)}</button>`;
  const min = 'step=".01" min="0"';
  const wordCount = target.object?.words?.length ?? 0;
  const timing = `<div class="property-values pair">
    ${propertyNumber("In", "s", 'data-field="cue-start"', Math.max(0, target.startMs / 1000), min)}
    ${propertyNumber("Out", "s", 'data-field="cue-end"', target.endMs / 1000, min)}
  </div>${wordCount ? `<p class="property-origin">${wordCount} timed word${wordCount === 1 ? "" : "s"} synced</p>` : ""}`;
  return `<div class="caption-editor">
    <label><span class="caption-editor-label">${icon("captions")} Lyric text</span><textarea data-field="cue-text" aria-label="Lyric text" maxlength="120">${escape(target.object.text)}</textarea></label>
    <div class="caption-toolbar"><div class="control-row">
      ${arrow(cues[index - 1], "chevron-left", "Previous cue")}
      <span title="Cue number">${index + 1} / ${cues.length}</span>
      ${arrow(cues[index + 1], "chevron-right", "Next cue")}
      </div><div class="control-row">
      ${iconButton("add-cue", "plus", "Add cue at playhead")}
      ${iconButton("remove-cue", "trash-2", "Delete cue (Delete)")}
    </div></div>
  </div>${propertyGroup("timer", "Timing", timing)}${layerFields(project, target.id)}`;
}

function lookProperties(project) {
  return `${propertyGroup(
    "clapperboard",
    "Visual treatment",
    `<div class="treatment-choices" role="group" aria-label="Visual treatment">
    ${Object.entries(styles)
      .map(
        ([
          id,
          style,
        ]) => `<label class="treatment-choice" title="${escape(style.label)}">
      <input type="radio" name="visual-treatment" data-field="template" value="${id}"${id === project.look.template ? " checked" : ""}>
      <span style="--treatment-color:${style.accent}"><img alt="" src="${escape(art[style.assets[0]].src)}"><strong>${escape(style.name)}</strong></span>
    </label>`,
      )
      .join("")}
  </div>`,
  )}
  ${propertyGroup(
    "captions",
    "Lyrics",
    `${segment(
      "lyrics",
      [
        ["line", "Line"],
        ["karaoke", "Karaoke"],
        ["hidden", "Off"],
      ],
      project.look.lyrics,
    )}
    ${anchorChoices('data-field="lyricPosition"', project.look.lyricPosition ?? "bottom")}`,
  )}
  ${propertyGroup(
    "palette",
    "Accent",
    `<div class="color-palette">${[
      ["#bea5ff", "Lilac"],
      ["#856bff", "Violet"],
      ["#a5e4ef", "Ice"],
      ["#ffbb7c", "Amber"],
      ["#ffe1e9", "Rose"],
    ]
      .map(
        ([value, label]) =>
          `<button type="button" class="swatch" style="--tone:${value}" data-look="accent" data-value="${value}" aria-label="${label}" title="${label}" aria-pressed="${value === project.look.accent}"></button>`,
      )
      .join("")}</div>`,
  )}
  ${propertyGroup(
    "layers-3",
    "Overlay defaults",
    `${visibilitySwitch("Title", 'data-field="show-title"', project.look.title !== false)}
    ${visibilitySwitch("Waveform", 'data-field="show-waveform"', project.look.waveform || project.look.overlay === true || project.look.overlay === "waveform")}`,
  )}`;
}

function renderTranscriptionSection(project, transcription, canTranscribe) {
  const draft = transcription;
  const allLines = draft?.cues ?? [];
  const timedWordCount = allLines.reduce(
    (sum, cue) => sum + (cue.words?.length ?? 0),
    0,
  );
  const inRangeLines = allLines
    .map((cue, index) => ({ cue, index }))
    .filter(
      ({ cue }) =>
        cue.endMs > project.range.startMs && cue.startMs < project.range.endMs,
    );
  const outOfRangeCount = allLines.length - inRangeLines.length;
  const status = !canTranscribe
    ? "Audio transcription is unavailable on this server."
    : draft?.status === "working"
      ? draft.mode === "sync"
        ? "Syncing word-level lyric timing to audio…"
        : "Transcribing & syncing words to audio…"
      : draft?.error ||
        (draft?.status === "ready" && allLines.length === 0
          ? "No speech or vocals were detected."
          : draft?.status === "ready" && inRangeLines.length === 0
            ? "Vocals were detected outside the active mix excerpt. Expand Mix In/Out to include them."
            : "");
  const review = allLines.length
    ? `${timedWordCount ? `<p class="property-origin">Word-level timing synced · ${allLines.length} line${allLines.length === 1 ? "" : "s"} · ${timedWordCount} word${timedWordCount === 1 ? "" : "s"}</p>` : ""}<ol class="transcript-list" aria-label="Timed transcript">${allLines
        .map((cue, idx) => {
          const relativeMs = cue.startMs - project.range.startMs;
          const outside =
            cue.endMs <= project.range.startMs ||
            cue.startMs >= project.range.endMs;
          return `<li class="${outside ? "outside-range" : ""}">
            <button type="button" class="transcript-seek" data-transcript-seek="${Math.max(0, relativeMs)}" ${outside ? 'disabled title="Outside active mix excerpt"' : 'title="Seek preview to line"'}>${formatTime(Math.max(0, relativeMs))}</button>
            <input type="text" data-transcript-line="${idx}" value="${escape(cue.text)}" aria-label="Transcript line ${idx + 1}" maxlength="120">
          </li>`;
        })
        .join("")}</ol>
      ${outOfRangeCount > 0 ? `<p class="property-origin">${outOfRangeCount} line${outOfRangeCount === 1 ? "" : "s"} outside current mix excerpt (${formatTime(project.range.startMs, false)}–${formatTime(project.range.endMs, false)}).</p>` : ""}
      <div class="control-row transcript-actions">
        <button type="button" class="primary" data-action="apply-transcript">${project.lyrics.length ? "Replace lyrics" : "Add as lyrics"}</button>
        ${project.lyrics.length ? '<button type="button" class="secondary" data-action="append-transcript">Merge</button>' : ""}
        <button type="button" class="subtle" data-action="dismiss-transcript">Discard</button>
      </div>`
    : "";
  return propertyGroup(
    "captions",
    "Transcription",
    `${status ? `<p class="${draft?.error ? "assistant-error" : "assistant-hint"}" role="status">${escape(status)}</p>` : ""}
     ${
       review ||
       `<button type="button" class="take-shortcut" data-action="transcribe-track" ${!canTranscribe || draft?.status === "working" ? "disabled" : ""}>${icon("captions")} ${draft ? (draft.status === "working" ? "Syncing…" : "Try again") : "Transcribe track"}</button>`
     }`,
  );
}

export function inspector(
  panel,
  project,
  target,
  assets,
  assistantMarkup = "",
  {
    guest,
    readOnly,
    canTranscribe = false,
    videoEnabled = true,
    transcription,
  } = {},
) {
  const activeTab = panel === "style" ? "properties" : panel;
  const tabs = [
    ["properties", "Inspector"],
    ["layers", "Captions"],
    ["assistant", "AI Studio"],
  ]
    .filter(([id]) => !guest || id !== "assistant")
    .map(
      ([id, name]) =>
        `<button type="button" data-inspector-tab="${id}" aria-pressed="${activeTab === id}" class="${activeTab === id ? "active" : ""}">${name}</button>`,
    )
    .join("");
  if (activeTab === "assistant") {
    return `<div class="inspector-tabs">${tabs}</div><div class="assistant-panel">${assistantMarkup}</div>`;
  }
  const sceneIndex =
    target.kind === "scene"
      ? project.shots.findIndex((s) => s.id === target.id)
      : -1;
  const identity = {
    project: ["sliders-horizontal", "Project", project.title],
    scene: [
      "film",
      sceneIndex >= 0
        ? `Scene ${sceneIndex + 1} of ${project.shots.length}`
        : "Scene",
      target.name,
    ],
    lyric: ["captions", "Lyric cue", target.object?.text || "Lyric cue"],
    title: ["type", "Overlay", "Title"],
    waveform: ["audio-lines", "Overlay", "Waveform"],
    master: ["music", "Audio", "Master audio"],
  };
  const [glyph, category, name] =
    identity[target.kind === "overlay" ? target.id : target.kind];
  const isChildTarget = activeTab === "properties" && target.kind !== "project";
  const jumpButton =
    isChildTarget &&
    (target.kind === "scene" ||
      target.kind === "lyric" ||
      target.kind === "overlay")
      ? `<button type="button" class="crumb-jump" data-transcript-seek="${Math.max(0, Math.round(target.startMs))}" title="Jump playhead to start of ${escape(name)}">${formatTime(Math.max(0, target.startMs))}</button>`
      : "";
  const breadcrumb =
    activeTab === "layers"
      ? `<div class="selection-heading">
          <span class="selection-glyph" aria-hidden="true">${icon("captions")}</span>
          <div><small>Script &amp; Overlays</small><strong>Captions, Title &amp; Waveform</strong></div>
          ${guest ? "" : iconButton("ask-project", "sparkles", "Edit captions or overlays with AI")}
        </div>`
      : `<div class="selection-heading">
          <span class="selection-glyph" aria-hidden="true">${icon(glyph)}</span>
          <div>
            <small class="inspector-breadcrumb">${isChildTarget ? `<button type="button" class="crumb-link" data-select-kind="project" title="Back to Project look &amp; settings">${icon("chevron-left")} Project</button><span>/</span>` : ""}<span>${category}</span></small>
            <strong title="${escape(name)}">${escape(name)}</strong>
          </div>
          ${jumpButton}
          ${guest ? "" : target.kind === "project" ? iconButton("ask-project", "sparkles", "Ask AI about the project") : iconButton("ask-selection", "sparkles", "Ask AI about selection")}
        </div>`;

  let body;
  if (activeTab === "layers") {
    const titleEnabled = readLayer(project, "title")?.enabled;
    const waveEnabled = readLayer(project, "waveform")?.enabled;
    const cues = cueIndices(project);
    const scriptRows = cues.length
      ? `<ol class="transcript-list script-list" aria-label="Project lyrics">${cues
          .map((cue) => {
            const relMs = Math.max(0, cue.startMs - project.range.startMs);
            const activeCue =
              target.kind === "lyric" && target.cueIndex === cue.index;
            return `<li class="${activeCue ? "active-cue" : ""}">
              <button type="button" class="transcript-seek" data-transcript-seek="${relMs}" title="Seek preview to ${formatTime(relMs)}">${formatTime(relMs)}</button>
              <input type="text" data-cue-inline="${cue.index}" value="${escape(cue.text)}" aria-label="Lyric cue ${cue.index + 1}" maxlength="120" ${readOnly ? "readonly" : ""}>
              <button type="button" class="icon-btn cue-inspect-btn" data-cue="${cue.index}" aria-label="Inspect timing &amp; placement" title="Inspect timing &amp; placement">${icon("sliders-horizontal")}</button>
            </li>`;
          })
          .join("")}</ol>`
      : `<p class="assistant-hint">No lyric cues in this excerpt yet. Add a line at the playhead or transcribe the master track.</p>`;
    body = `${propertyGroup(
      "layers-3",
      "Overlays",
      `<div class="overlay-quick-list">
        <div class="overlay-quick-row">
          ${visibilitySwitch("Title card", 'data-field="show-title"', Boolean(titleEnabled))}
          <button type="button" class="subtle" data-select-kind="overlay" data-select-id="title">Position &amp; timing</button>
        </div>
        <div class="overlay-quick-row">
          ${visibilitySwitch("Audio waveform", 'data-field="show-waveform"', Boolean(waveEnabled))}
          <button type="button" class="subtle" data-select-kind="overlay" data-select-id="waveform">Position &amp; timing</button>
        </div>
      </div>`,
    )}
    ${!guest && !readOnly && (transcription?.cues?.length || transcription?.status === "working" || transcription?.error) ? renderTranscriptionSection(project, transcription, canTranscribe) : ""}
    ${propertyGroup(
      "captions",
      "Lyrics & style",
      `${segment(
        "lyrics",
        [
          ["line", "Line"],
          ["karaoke", "Karaoke"],
          ["hidden", "Off"],
        ],
        project.look.lyrics,
      )}
      ${
        readOnly
          ? ""
          : `<div class="control-row script-toolbar">
        <button type="button" class="secondary" data-action="add-cue">${icon("plus")} Add line</button>
        ${guest || !project.lyrics.length ? "" : `<button type="button" class="secondary" data-action="sync-lyrics-timing" ${!canTranscribe || transcription?.status === "working" ? 'disabled title="Audio transcription is unavailable on this server."' : 'title="Align word-level lyric timing to the audio track"'}>${icon("timer")} Sync timing</button>`}
        ${guest ? "" : `<button type="button" class="subtle" data-action="transcribe-track" ${!canTranscribe || transcription?.status === "working" ? 'disabled title="Audio transcription is unavailable on this server."' : ""}>${icon("audio-lines")} Transcribe</button>`}
      </div>`
      }
      ${scriptRows}`,
    )}`;
  } else if (target.kind === "scene") {
    body = sceneProperties(project, target, assets, guest, videoEnabled);
  } else if (target.kind === "lyric") {
    body = lyricProperties(project, target);
  } else if (target.kind === "overlay") {
    body = `${
      target.id === "title"
        ? `<div class="caption-editor"><label><span class="caption-editor-label">${icon("type")} Title text</span><input data-field="project-title" aria-label="Title text" maxlength="65" value="${escape(project.title)}"></label></div>`
        : `<div class="source-audio">${icon("audio-lines")}<span>Audio source</span><strong>Master audio</strong></div>`
    }${layerFields(project, target.id, { timing: true })}`;
  } else if (target.kind === "master") {
    body = propertyGroup(
      "audio-lines",
      "Master audio excerpt",
      `<div class="property-values pair">
      ${propertyNumber("In", "s", 'data-field="range-start"', project.range.startMs / 1000, "step=.01 min=0")}
      ${propertyNumber("Out", "s", 'data-field="range-end"', project.range.endMs / 1000, "step=.01 min=0")}
      </div><button type="button" class="take-shortcut" data-action="pick-master">${icon("music")} Choose master audio ${icon("arrow-up-right")}</button>`,
    );
    if (!guest && !readOnly) {
      body += renderTranscriptionSection(project, transcription, canTranscribe);
    }
  } else {
    body = lookProperties(project);
  }
  const fields =
    readOnly && activeTab !== "layers"
      ? `<fieldset disabled class="readonly-properties">${body}</fieldset>`
      : body;
  return `<div class="inspector-tabs">${tabs}</div>${breadcrumb}<div class="panel-scroll inspector-body">${fields}</div>`;
}

export function timeline(
  project,
  track,
  target,
  assets,
  timeMs,
  zoom,
  {
    guest = false,
    readOnly = false,
    canGenerateClip = false,
    canTranscribe = false,
    mixBarOpen = true,
    overlaysOpen = null,
  } = {},
) {
  const { startMs, endMs } = project.range;
  const shotId = target.kind === "scene" ? target.id : null;
  const cueIndex = target.kind === "lyric" ? target.cueIndex : null;
  const duration = endMs - startMs;
  const percentage = (ms) => 100 * clamp((ms - startMs) / duration, 0, 1);
  const relative = (start, end) =>
    `left:${percentage(start)}%;width:${percentage(end) - percentage(start)}%`;
  const playhead = (kind) =>
    `<span class="playhead ${kind}" style="left:${percentage(timeMs + startMs)}%"></span>`;
  const step = [250, 500, 1000, 2000, 5000, 10000, 15000, 30000, 60000].find(
    (ms) => ms >= duration / (6 * zoom),
  );
  const lastStepMultiple = Math.max(0, Math.ceil(duration / step - 0.45) - 1) * step;
  const hideNearEnd = duration - lastStepMultiple < step * 0.35;
  const marker = (ms, end = false) =>
    `<span class="tick${end ? " end" : ""}" style="left:${(100 * ms) / duration}%">${formatTime(ms, ms % 1000 !== 0)}</span>`;
  const markers =
    Array.from(
      { length: Math.max(1, Math.ceil(duration / step - 0.45)) },
      (_, i) => {
        const ms = i * step;
        return hideNearEnd && i > 0 && ms === lastStepMultiple ? "" : marker(ms);
      },
    ).join("") + marker(duration, true);
  const rangeStart = (100 * startMs) / track.durationMs;
  const rangeWidth = (100 * duration) / track.durationMs;
  const visuals = project.shots
    .map((shot, i) => {
      const asset = assets[shot.assetId];
      const filmstrip = asset?.kind === "video" && asset.filmstripSrc;
      const thumbnail = filmstrip || visualPoster(asset);
      const artStyle = thumbnail
        ? `;--scene-thumbnail:url(${escape(JSON.stringify(thumbnail))})${filmstrip ? ";background-size:100% 100%" : ""}`
        : "";
      const videoChip =
        asset?.kind === "video" && !thumbnail
          ? `<span data-video-placeholder aria-hidden="true" style="flex:none;opacity:.75">${icon("film")}</span>`
          : "";
      return `<button type="button" class="segment scene ${shot.id === shotId ? "selected" : ""}" style="${relative(shot.startMs, shot.endMs)}${artStyle}" data-shot="${escape(shot.id)}" data-scene-asset="${escape(shot.assetId)}" aria-label="Scene ${i + 1}: ${escape(shot.name)}" aria-pressed="${shot.id === shotId}" title="Scene ${i + 1}: ${escape(shot.name)} (${((shot.endMs - shot.startMs) / 1000).toFixed(1)} s)${readOnly ? "" : " · Click to select, double-click to jump playhead, drag to reorder"}"><em class="scene-num">${i + 1}</em>${videoChip}<span>${escape(shot.name)}</span></button>
      ${!readOnly && i + 1 < project.shots.length ? `<button type="button" class="cut-handle" data-cut="${escape(shot.id)}" style="left:${percentage(shot.endMs)}%" aria-label="Trim between scenes ${i + 1} and ${i + 2}" title="Drag to roll cut between Scene ${i + 1} and Scene ${i + 2}"></button>` : ""}`;
    })
    .join("");
  const cues = cueIndices(project)
    .map((cue) => {
      const active = cue.index === cueIndex;
      const handles =
        active && !readOnly
          ? ["start", "end"]
              .map(
                (edge) =>
                  `<button type="button" class="trim-handle ${edge}" data-cue-edge="${edge}" data-index="${cue.index}" style="left:${percentage(cue[edge + "Ms"])}%" aria-label="Trim lyric ${edge}" title="Drag to trim lyric ${edge}"></button>`,
              )
              .join("")
          : "";
      return `<button type="button" class="segment lyric ${active ? "selected" : ""}" data-cue="${cue.index}" style="${relative(cue.startMs, cue.endMs)}" aria-pressed="${active}" title="${escape(cue.text)}${readOnly ? "" : " · Drag to move"}"><span>${escape(cue.text)}</span></button>${handles}`;
    })
    .join("");
  const titleLayer = readLayer(project, "title");
  const waveLayer = readLayer(project, "waveform");
  const activeOverlayCount =
    (titleLayer?.enabled ? 1 : 0) + (waveLayer?.enabled ? 1 : 0);
  const showOverlays =
    overlaysOpen === null
      ? activeOverlayCount > 0 || target.kind === "overlay"
      : Boolean(overlaysOpen);
  const overlayTracks = showOverlays
    ? [
        ["title", "Title", "type", titleLayer],
        ["waveform", "Waveform", "audio-lines", waveLayer],
      ]
        .map(([id, label, glyph, layer]) => {
          const active = target.kind === "overlay" && target.id === id;
          const handles =
            active && !readOnly
              ? ["start", "end"]
                  .map(
                    (edge) =>
                      `<button type="button" class="trim-handle ${edge}" data-overlay-id="${id}" data-overlay-edge="${edge}" style="left:${percentage(startMs + layer[edge + "Ms"])}%" aria-label="Trim ${label.toLowerCase()} ${edge}"></button>`,
                  )
                  .join("")
              : "";
          return `<div class="lane-label">${icon(glyph)} ${label}</div><div class="timeline-track overlay-track" data-overlay-track="${id}"><button type="button" class="segment overlay-segment ${active ? "selected" : ""} ${layer.enabled ? "" : "layer-off"}" data-overlay-id="${id}" data-overlay-edge="move" aria-pressed="${active}" style="${relative(startMs + layer.startMs, startMs + layer.endMs)}" title="${label}${readOnly ? "" : " · Drag to move"}"><span>${label}${layer.enabled ? "" : " · Hidden"}</span></button>${handles}${playhead("")}</div>`;
        })
        .join("")
    : "";
  const peaks = (track.peaks ?? []).slice(
    Math.floor((startMs / track.durationMs) * (track.peaks?.length ?? 0)),
    Math.ceil((endMs / track.durationMs) * (track.peaks?.length ?? 0)),
  );
  const sections = (track.sections ?? [])
    .map(
      (s, i) =>
        `<button type="button" class="subtle" data-section="${i}" title="${formatTime(s.startMs, false)}–${formatTime(s.endMs ?? Math.min(track.durationMs, s.startMs + 12000), false)}">${escape(s.label)}</button>`,
    )
    .join("");
  const genDisabled = !canGenerateClip
    ? 'disabled title="Video generation is unavailable on this server."'
    : 'title="Generate a clip at the playhead or end"';
  const transcribeDisabled = !canTranscribe
    ? 'disabled title="Audio transcription is unavailable on this server."'
    : 'title="Transcribe master audio into timed lyrics"';
  return `<div class="panel-header">
    <div class="timeline-heading">
      <h2>Timeline</h2>
      <span>${(duration / 1000).toFixed(1)} s</span>
      <button type="button" class="subtle timeline-toggle ${mixBarOpen ? "active" : ""}" data-action="toggle-mix-bar" aria-expanded="${mixBarOpen}" title="Toggle mix excerpt bar">${icon("audio-lines")} Mix ${formatTime(startMs, false)}–${formatTime(endMs, false)}</button>
      <button type="button" class="subtle timeline-toggle ${showOverlays ? "active" : ""}" data-action="toggle-overlays" aria-expanded="${showOverlays}" title="Show or hide Title and Waveform overlay lanes">${icon("layers-3")} Overlays${activeOverlayCount ? ` · ${activeOverlayCount}` : ""}</button>
    </div>
    <div class="timeline-actions">
      <div class="timeline-zoom" role="group" aria-label="Timeline zoom">
        ${iconButton("zoom-out", "minus", "Zoom timeline out", zoom === 1 ? "disabled" : "")}
        <button type="button" class="subtle" data-action="zoom-fit" title="Fit timeline" aria-label="Fit timeline">${zoom === 1 ? "Fit" : zoom + "×"}</button>
        ${iconButton("zoom-in", "plus", "Zoom timeline in", zoom === 4 ? "disabled" : "")}
      </div>
      ${
        readOnly
          ? ""
          : `<button type="button" class="subtle" data-action="split" title="Split scene at playhead (S)">${icon("scissors")} Split</button>
      ${shotId ? `<button type="button" class="subtle" data-action="duplicate-shot" title="Duplicate selected scene (Ctrl+D)">${icon("copy")} Duplicate</button>` : ""}
      ${shotId && project.shots.length > 1 ? `<button type="button" class="subtle" data-action="remove-shot" title="Delete selected scene (Delete)">${icon("trash-2")} Delete</button>` : ""}
      <button type="button" class="secondary" data-action="add-shot" title="Add a scene from Media">${icon("plus")} Scene</button>
      ${guest ? "" : `<button type="button" class="secondary" data-action="generate-timeline-clip" ${genDisabled}>${icon("sparkles")} Generate clip</button>`}
      <button type="button" class="secondary" data-action="add-cue" title="Add lyric cue at playhead">${icon("captions")} Lyric</button>
      ${guest ? "" : `<button type="button" class="subtle" data-action="transcribe-track" ${transcribeDisabled}>${icon("audio-lines")} Transcribe track</button>`}`
      }
    </div></div>
    <div class="range-editor" ${mixBarOpen ? "" : "hidden"}><strong>Mix excerpt</strong>
      <div class="range-wave" id="full-wave" aria-label="Full mix waveform with selection">${meter(track.peaks ?? [], 180)}
        <div class="range-overlay" style="left:${rangeStart}%;width:${rangeWidth}%">
          ${
            readOnly
              ? ""
              : `<button type="button" class="range-move" data-mix="move" data-surface="source" aria-label="Move mix selection" title="Drag the selection to move it"></button>
          <button type="button" class="range-handle start" data-mix="start" data-surface="source" aria-label="Trim mix selection start" title="Drag to trim the mix in point"></button>
          <button type="button" class="range-handle end" data-mix="end" data-surface="source" aria-label="Trim mix selection end" title="Drag to trim the mix out point"></button>`
          }
        </div></div>
      <div class="section-options timeline-actions">${readOnly ? "" : sections}</div>
      <div class="field-grid">
        <label>In <input data-field="range-start" type="number" step=".01" min="0" value="${(startMs / 1000).toFixed(2)}" aria-label="Mix selection start in seconds" ${readOnly ? "readonly" : ""}></label>
        <label>Out <input data-field="range-end" type="number" step=".01" min="0" value="${(endMs / 1000).toFixed(2)}" aria-label="Mix selection end in seconds" ${readOnly ? "readonly" : ""}></label>
      </div>
    </div>
    <div class="tracklist"><div class="lanes" style="--tick-step:${(100 * step) / duration}%">
      <div class="lane-label"></div><div class="timeline-track ruler" tabindex="0" role="slider" aria-label="Playhead" aria-valuemin="0" aria-valuenow="${Math.round(timeMs)}" aria-valuetext="${formatTime(timeMs)}" aria-valuemax="${duration}">${markers}${playhead("head")}</div>
      <div class="lane-label">${icon("film")} Scenes ${readOnly ? "" : `<button type="button" class="icon-btn choose-master" data-action="add-shot" aria-label="Add scene" title="Add a scene">${icon("plus")}</button>`}</div><div class="timeline-track scene-track" id="scene-track" data-drop-zone="scenes">${visuals}<span class="timeline-guide" hidden></span><div class="scene-drop-indicator" id="scene-drop-indicator" hidden><span class="scene-drop-badge" id="scene-drop-badge"></span></div>${playhead("")}</div>
      <div class="lane-label">${icon("audio-lines")} Master ${readOnly ? "" : `<button type="button" class="icon-btn choose-master" data-action="pick-master" aria-label="Choose master audio" title="Choose master audio">${icon("plus")}</button>`}</div><div class="timeline-track audio-track" data-drop-zone="master"><button type="button" class="segment audio ${target.kind === "master" ? "selected" : ""}" title="${readOnly ? "Click to seek" : "Click to seek or drag to slide the excerpt"}" data-mix="move" data-surface="timeline" aria-label="Master audio" aria-pressed="${target.kind === "master"}">${meter(peaks, 110, true)}</button>
      ${
        readOnly
          ? ""
          : `<button type="button" class="trim-handle start" data-mix="start" data-surface="timeline" style="left:0%" aria-label="Trim master audio start" title="Drag to trim the mix in point"></button>
      <button type="button" class="trim-handle end" data-mix="end" data-surface="timeline" style="left:100%" aria-label="Trim master audio end" title="Drag to trim the mix out point"></button>`
      }${playhead("")}</div>
      <div class="lane-label">${icon("captions")} Lyrics ${readOnly ? "" : `<button type="button" class="icon-btn choose-master" data-action="add-cue" aria-label="Add lyric cue" title="Add lyric cue at playhead">${icon("plus")}</button>`}</div><div class="timeline-track lyrics-track" data-lane="lyrics">${cues}${cues || readOnly ? "" : '<span class="empty-lane">Click + or Lyric to add a caption at the playhead</span>'}${playhead("")}</div>
      ${overlayTracks}
    </div></div>
    <div class="timeline-status" id="timeline-status">${readOnly ? "Select a clip to inspect it. Scrub the ruler to review." : "Drag clips from Media onto timeline seams to insert (center to replace, end to append) · Drag seams to roll cuts · Press S to split."}</div>`;
}

export function createScreen(tracks, draft, trackCover, modes = "", assets = {}) {
  const template = styles[draft.template];
  const track = tracks.find((t) => t.id === draft.trackId) ?? tracks[0];
  const audioSrc =
    assets[track.audioAssetId]?.src ?? `/media/${track.audioAssetId}`;
  return `<main class="common">
    <div class="view-header"><div><h1>Create a music video</h1><p>Choose a track, pick a visual look, then cut scenes and footage in Studio.</p></div>
      <button type="button" class="secondary" data-action="import">${icon("import")} Import track</button></div>
    ${modes}
    <div class="create-grid">
      <section class="panel create-panel">
        <h2>New project</h2>
        <label class="field">Track<select data-field="create-track">${tracks.map((t) => `<option value="${escape(t.id)}"${selected(t.id, draft.trackId)}>${escape(t.title)} (${formatTime(t.durationMs, false)})</option>`).join("")}</select></label>
        <div class="field"><label for="visual-direction">Mood &amp; motion keywords <span class="field-optional">(optional)</span></label><textarea id="visual-direction" data-field="create-direction" placeholder="e.g. ocean, violet, slow pull back — sets initial artwork, accent, and camera motion" maxlength="280">${escape(draft.direction)}</textarea></div>
        <div class="field"><h2>Treatment</h2><div class="look-gallery">${Object.entries(
          styles,
        )
          .map(
            ([
              key,
              style,
            ]) => `<button type="button" class="look-card" data-draft-style="${key}" aria-pressed="${key === draft.template}">
          <img src="${art[style.assets[0]].src}" alt=""><span>${style.name}</span></button>`,
          )
          .join("")}</div></div>
        <button type="button" class="primary" data-action="create-project">${icon("sparkles")} Create starter cut</button>
        <p class="media-note" style="margin-left:0">Builds an editable starter timeline from the selected track and bundled artwork.</p>
      </section>
      <aside class="gallery">
        <div class="feature-card" style="--cover:url('${escape(art[template.assets[0]].src)}')">
          <h2>${template.name}</h2><p>${template.label} · ${escape(track.title)} · ${formatTime(track.durationMs, false)}</p>
        </div>
        <div class="panel track-preview-card">
          <div class="track-preview-head">
            <img src="${escape(trackCover(track))}" class="project-cover" width="46" height="46" alt="">
            <div>
              <strong>${escape(track.title)}</strong>
              <p>${formatTime(track.durationMs, false)}${track.bpm ? ` · ${Number(track.bpm)} BPM` : ""} · Default excerpt ${formatTime(track.range.startMs, false)}–${formatTime(track.range.endMs, false)}</p>
            </div>
          </div>
          ${track.peaks?.length ? `<div class="track-preview-wave">${meter(track.peaks, 96)}</div>` : ""}
          <audio controls preload="metadata" src="${escape(audioSrc)}" aria-label="Preview ${escape(track.title)}"></audio>
        </div>
      </aside>
    </div>
  </main>`;
}

export function libraryScreen(projects, tracks, trackCover, projectCover) {
  return `<main class="common">
    <div class="view-header"><div><h1>Library</h1><p>Open a saved project, duplicate a cut, or start a new cut from a track.</p></div>
      <button type="button" class="primary" data-nav="create">${icon("plus")} New project</button></div>
    <h2 class="library-head">Projects</h2><div class="library-grid">
      ${projects
        .map(
          (p) => `<div class="library-card-wrap">
        <button type="button" class="library-card" data-project="${escape(p.id)}"><img src="${escape(projectCover(p))}" alt=""><div><strong>${escape(p.title)}</strong><p>${formats[p.format].label} · ${((p.range.endMs - p.range.startMs) / 1000).toFixed(1)} s · ${p.shots.length} scene${p.shots.length === 1 ? "" : "s"}</p></div></button>
        <div class="library-card-actions">
          <button type="button" class="icon-btn" data-duplicate-project="${escape(p.id)}" aria-label="Duplicate ${escape(p.title)}" title="Duplicate cut">${icon("copy")}</button>
          ${projects.length > 1 && p.id !== "the-last-greenhouse" ? `<button type="button" class="icon-btn" data-delete-project="${escape(p.id)}" aria-label="Delete ${escape(p.title)}" title="Delete project">${icon("trash-2")}</button>` : ""}
        </div>
      </div>`,
        )
        .join("")}
    </div>
    <h2 class="library-head">Tracks <span class="library-subhead">Click a track to start a new cut</span></h2><div class="library-grid">
      ${tracks.map((t) => `<button type="button" class="library-card" data-new-track="${escape(t.id)}"><img src="${escape(trackCover(t))}" alt=""><div><strong>${escape(t.title)}</strong><p>${formatTime(t.durationMs, false)}${t.bpm ? ` · ${t.bpm} BPM` : ""}</p></div></button>`).join("")}
    </div>
  </main>`;
}
