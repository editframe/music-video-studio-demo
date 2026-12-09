import { layerLayout, listLayers, normalizeLayerOverrides } from "./layers.mjs";
import { previewManifest } from "./preview-media.mjs";

export const FORMATS = Object.freeze({
  portrait: Object.freeze({ width: 720, height: 1280, label: "9:16" }),
  square: Object.freeze({ width: 960, height: 960, label: "1:1" }),
  landscape: Object.freeze({ width: 1280, height: 720, label: "16:9" }),
});

const MAX_TIMELINE_MS = 24 * 60 * 60 * 1000;
export const MAX_RENDER_MS = 4 * 60 * 1000;
const FPS = 30;
const MOTIONS = ["still", "push", "pan", "pull"];
const TEMPLATES = ["cinematic", "cover", "kinetic"];

function time(value, field) {
  if (!Number.isInteger(value) || value < 0 || value > MAX_TIMELINE_MS) {
    throw new Error(`${field} must be a nonnegative integer in milliseconds.`);
  }
  return value;
}

function span(value, field) {
  const start = time(value?.startMs, `${field} start`);
  const end = time(value?.endMs, `${field} end`);
  if (end <= start) throw new Error(`${field} end must follow its start.`);
  return { start, end };
}

function intersection(a, b) {
  const start = Math.max(a.start, b.start);
  const end = Math.min(a.end, b.end);
  return start < end ? { start, end } : null;
}

function assetId(value) {
  if (typeof value !== "string" || !value.trim() || value.length > 250) {
    throw new Error("A media asset ID is required.");
  }
  return value;
}

function prepare(project) {
  const range = span(project?.range, "Selection");
  const durationMs = range.end - range.start;
  if (durationMs > MAX_RENDER_MS)
    throw new Error("Choose a range of four minutes or less.");

  const selection = { ...range, durationMs };
  const audioOrigin = time(project.audio?.projectOriginMs ?? 0, "Audio origin");
  if (range.start < audioOrigin)
    throw new Error("Selection begins before the audio origin.");
  const audioIn = range.start - audioOrigin;
  const audioOut = range.end - audioOrigin;
  if (
    project.audio?.durationMs != null &&
    audioOut > time(project.audio.durationMs, "Audio duration")
  ) {
    throw new Error("Selection ends after the source audio.");
  }
  const mixId = assetId(project.audio?.assetId);

  const inputShots = project.shots ?? [];
  if (!Array.isArray(inputShots) || inputShots.length > 120)
    throw new Error("Use up to 120 shots.");
  const shots = inputShots
    .flatMap((shot) => {
      const bounds = span(shot, "Shot");
      const clipped = intersection(bounds, range);
      if (!clipped) return [];
      const sourceStart = time(shot.sourceStartMs ?? 0, "Shot source start");
      return [
        {
          ...clipped,
          assetId: assetId(shot.assetId),
          sourceIn: clipped.start - bounds.start + sourceStart,
          sourceOut: clipped.end - bounds.start + sourceStart,
          motion: MOTIONS.includes(shot.motion) ? shot.motion : "push",
        },
      ];
    })
    .sort((a, b) => a.start - b.start);
  if (
    shots.some((shot, index) => index > 0 && shots[index - 1].end > shot.start)
  ) {
    throw new Error("Shots within the selected range cannot overlap.");
  }
  return { selection, mixId, audioIn, audioOut, shots };
}

export function collectCompositionAssets(project) {
  const { mixId, shots } = prepare(project);
  const assets = [{ assetId: mixId, kind: "audio" }];
  const seen = new Set([mixId]);
  for (const shot of shots) {
    if (!seen.has(shot.assetId)) {
      seen.add(shot.assetId);
      assets.push({ assetId: shot.assetId, kind: "visual" });
    }
  }
  return assets;
}

function escapeHtml(value) {
  return String(value).replace(
    /[&<>"']/g,
    (character) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      })[character],
  );
}

function mediaFor(resolveAsset, id, role) {
  const value = resolveAsset(id, role);
  const media = typeof value === "string" ? { src: value } : value;
  let attribute;
  if (
    typeof media?.fileId === "string" &&
    media.fileId.trim() &&
    media.fileId.length <= 250
  ) {
    attribute = `file-id="${escapeHtml(media.fileId)}"`;
  } else if (
    typeof media?.src === "string" &&
    /^(?:\/(?!\/)|https?:\/\/|blob:)/i.test(media.src)
  ) {
    attribute = `src="${escapeHtml(media.src)}"`;
  } else {
    throw new Error(`No usable media source for ${id}.`);
  }
  let kind = media.kind;
  if (!kind) {
    const src = media.src ?? "";
    kind =
      role === "audio"
        ? "audio"
        : /\.(mp4|mov|webm|m4v)(?:[?#]|$)/i.test(src)
          ? "video"
          : "image";
  }
  if (
    role === "audio" ? kind !== "audio" : kind !== "video" && kind !== "image"
  ) {
    throw new Error(`Unexpected media type for ${id}.`);
  }
  if (
    kind === "video" &&
    media.previewManifest &&
    media.previewManifest === previewManifest(media.src)
  ) {
    attribute += ` variants="${media.previewManifest}"`;
  }
  return { attribute, kind };
}

function trimmedText(value, length) {
  return typeof value === "string" ? value.trim().slice(0, length) : "";
}

function rebase({ start, end }, origin, text) {
  return { start: (start - origin) / 1000, end: (end - origin) / 1000, text };
}

function captionData(input, layers, selection, karaoke) {
  const segments = input
    .flatMap((line, index) => {
      const layer = layers[index];
      if (!layer.enabled) return [];
      const base = span(line, "Lyric");
      const clipped = intersection(base, selection);
      const text = trimmedText(line.text, 240);
      if (!clipped || !text) return [];
      const segment = { ...rebase(clipped, selection.start, text), layer };
      if (karaoke && Array.isArray(line.words)) {
        if (line.words.length > 150)
          throw new Error("Use up to 150 words per lyric line.");
        const words = line.words.flatMap((word) => {
          const valid = intersection(span(word, "Lyric word"), clipped);
          const wordText = trimmedText(word.text, 80);
          return valid && wordText
            ? [rebase(valid, selection.start, wordText)]
            : [];
        });
        if (words.length > 0)
          segment.words = words.sort((a, b) => a.start - b.start);
      }
      return [segment];
    })
    .sort((a, b) => a.start - b.start);
  // A clip may contain two coincident lyric cues. Keep the earlier cue through
  // the next cue's start so the caption engine has a single active interval.
  for (let i = 1; i < segments.length; i += 1) {
    segments[i - 1].end = Math.min(segments[i - 1].end, segments[i].start);
    if (segments[i - 1].words) {
      segments[i - 1].words = segments[i - 1].words
        .filter((word) => word.start < segments[i - 1].end)
        .map((word) => ({
          ...word,
          end: Math.min(word.end, segments[i - 1].end),
        }));
    }
  }
  return segments.filter((segment) => segment.start < segment.end);
}

function seconds(milliseconds) {
  return `${milliseconds / 1000}s`;
}

function placementStyle(layer) {
  const { width, verticalAnchor } = layerLayout(layer);
  const anchor = verticalAnchor * 100;
  return `left:${layer.x * 100}%;top:${layer.y * 100}%;width:${width * 100}%;color:${layer.color};transform:translate(-50%,${-anchor}%) scale(${layer.scale});transform-origin:50% ${anchor}%`;
}

function timedLayerAttributes(layer, durationMs, className) {
  const timed = layer.startMs > 0 || layer.endMs < durationMs;
  const timing = timed
    ? `;--studio-layer-in:${seconds(layer.startMs)};--studio-layer-length:${seconds(layer.endMs - layer.startMs)}`
    : "";
  return `class="${className}${timed ? " studio-timed-layer" : ""}" data-studio-layers="${layer.id}" style="${placementStyle(layer)}${timing}"`;
}

function captionMarkup(lines, layers, selection, karaoke, idPrefix) {
  const segments = captionData(lines, layers, selection, karaoke);
  const groups = new Map();
  for (const { layer, ...segment } of segments) {
    const style = placementStyle(layer);
    if (!groups.has(style)) groups.set(style, { segments: [], layerIds: [] });
    const group = groups.get(style);
    group.segments.push(segment);
    group.layerIds.push(layer.id);
  }
  const duration = seconds(selection.durationMs);
  return [...groups].map(([style, { segments, layerIds }], index) => {
    const cuesId = `${idPrefix}-cues${index ? `-${index}` : ""}`;
    const data = JSON.stringify({ segments, word_segments: [] }).replace(
      /</g,
      "\\u003c",
    );
    const script = `<script type="application/json" id="${cuesId}">${data}</script>`;
    const caption = `<ef-captions class="studio-lyrics${karaoke ? " karaoke" : ""}" data-studio-layers="${escapeHtml(layerIds.join(" "))}" style="${style}" target="${idPrefix}-mix" captions-script="${cuesId}" duration="${duration}"></ef-captions>`;
    return { script, caption };
  });
}

function scene(body, duration) {
  return `<ef-timegroup class="studio-scene" mode="fixed" duration="${duration}">${body}</ef-timegroup>`;
}

function shotMarkup(shots, selection, resolveAsset) {
  const scenes = [];
  let cursor = selection.start;
  for (const shot of shots) {
    if (shot.start > cursor)
      scenes.push(scene("", seconds(shot.start - cursor)));
    const media = mediaFor(resolveAsset, shot.assetId, "visual");
    const duration = seconds(shot.end - shot.start);
    const common = `class="studio-picture motion-${shot.motion}" style="--shot-duration:${duration}" ${media.attribute}`;
    const picture =
      media.kind === "video"
        ? `<ef-video ${common} sourcein="${seconds(shot.sourceIn)}" sourceout="${seconds(shot.sourceOut)}" duration="${duration}" mute volume="0"></ef-video>`
        : `<ef-image ${common} duration="${duration}"></ef-image>`;
    scenes.push(scene(picture, duration));
    cursor = shot.end;
  }
  if (cursor < selection.end)
    scenes.push(scene("", seconds(selection.end - cursor)));
  return `<ef-timegroup mode="sequence" class="studio-pictures">${scenes.join("")}</ef-timegroup>`;
}

const STYLE = `
<style>
[data-studio-stage]{display:block;position:relative;isolation:isolate;overflow:hidden;background:#0d171b;color:#f9faff;font-family:"Arial",sans-serif}
[data-studio-stage] .studio-pictures,[data-studio-stage] .studio-scene{position:absolute;inset:0;display:block;overflow:hidden}
[data-studio-stage] .studio-scene[hidden]{display:none}
[data-studio-stage] .studio-picture{display:block;position:absolute;inset:0;overflow:hidden}
[data-studio-stage] .studio-picture>canvas{display:block;width:100%;height:100%;object-fit:cover}
[data-studio-stage] .motion-push{animation:studio-push var(--shot-duration) linear both paused}
[data-studio-stage] .motion-pan{animation:studio-pan var(--shot-duration) linear both paused}
[data-studio-stage] .motion-pull{animation:studio-pull var(--shot-duration) linear both paused}
@keyframes studio-push{from{transform:scale(1.02)}to{transform:scale(1.14)}}
@keyframes studio-pan{from{transform:scale(1.16) translateX(-4%)}to{transform:scale(1.16) translateX(4%)}}
@keyframes studio-pull{from{transform:scale(1.14)}to{transform:scale(1.02)}}
[data-studio-stage] .studio-grade{position:absolute;inset:0;pointer-events:none;background:linear-gradient(180deg,rgba(7,13,18,.52),transparent 35%,rgba(7,13,18,.18) 57%,rgba(7,13,18,.75))}
[data-studio-stage] .studio-title{position:absolute;padding-top:.55em;font-size:var(--title-size);line-height:1;letter-spacing:-.045em;font-weight:800;text-wrap:balance;text-shadow:0 .08em .35em #0a1117}
[data-studio-stage] .studio-title::before{content:"";display:block;position:absolute;top:0;left:0;width:1.28em;height:.075em;background:var(--studio-accent)}
[data-studio-stage] .studio-lyrics{display:block;position:absolute;text-align:center;font-size:var(--lyric-size);line-height:1.11;letter-spacing:-.037em;font-weight:800;text-wrap:balance;text-shadow:0 .04em .32em #071014,0 0 .1em #071014;white-space:pre-wrap}
[data-studio-stage] .studio-lyrics.karaoke ef-captions-active-word{color:var(--studio-accent)}
[data-studio-stage] .studio-wave{position:absolute;display:block;height:3.1%;overflow:hidden}
[data-studio-stage] .studio-wave canvas{width:100%;height:100%}
[data-studio-stage] .studio-timed-layer{visibility:hidden;animation:studio-layer-window var(--studio-layer-length) step-end var(--studio-layer-in) forwards paused}
@keyframes studio-layer-window{from{visibility:visible}to{visibility:hidden}}
[data-studio-stage].template-cover .studio-scene{inset:18% 10% 30%;border-radius:3%;background:#14272d}
[data-studio-stage].template-cover .studio-grade{background:linear-gradient(0deg,rgba(7,13,18,.26),transparent 65%)}
[data-studio-stage].template-kinetic .studio-name{letter-spacing:.03em;text-transform:uppercase}
[data-studio-stage].template-kinetic .studio-grade{background:linear-gradient(135deg,rgba(8,15,21,.56),transparent 32%),linear-gradient(0deg,rgba(7,13,18,.78),transparent 55%)}
[data-studio-stage].template-kinetic .studio-lyrics{font-size:calc(var(--lyric-size) * 1.12);letter-spacing:-.055em}
</style>`;

export function buildComposition(
  project,
  resolveAsset,
  { idPrefix = "studio" } = {},
) {
  if (typeof resolveAsset !== "function")
    throw new Error("A media resolver is required.");
  if (!/^[a-z][a-z0-9-]{0,48}$/i.test(idPrefix))
    throw new Error("Invalid composition ID prefix.");
  const { selection, mixId, audioIn, audioOut, shots } = prepare(project);
  const look = project.look ?? {};
  const format = Object.hasOwn(FORMATS, project.format)
    ? project.format
    : "portrait";
  const { width, height } = FORMATS[format];
  const template = TEMPLATES.includes(look.template)
    ? look.template
    : "cinematic";
  const accent = /^#[a-f\d]{6}$/i.test(look.accent) ? look.accent : "#deff91";
  const duration = seconds(selection.durationMs);
  const title = trimmedText(project.title, 120);
  const lines = project.lyrics ?? [];
  if (!Array.isArray(lines) || lines.length > 500)
    throw new Error("Use up to 500 lyric lines.");
  const layers = listLayers({
    ...project,
    lyrics: lines,
    layers: normalizeLayerOverrides(project.layers),
  });
  const titleLayer = layers[0];
  const waveLayer = layers.at(-1);
  const showTitle =
    title && titleLayer.enabled && titleLayer.startMs < titleLayer.endMs;
  const showWave = waveLayer.enabled && waveLayer.startMs < waveLayer.endMs;
  const karaoke = look.lyrics === "karaoke";
  const lyricTracks = captionMarkup(
    lines,
    layers.slice(1, -1),
    selection,
    karaoke,
    idPrefix,
  );
  const scripts = lyricTracks.map(({ script }) => script).join("");
  const captions = lyricTracks.map(({ caption }) => caption).join("");
  const audio = mediaFor(resolveAsset, mixId, "audio");
  const audioTag = `<ef-audio id="${idPrefix}-mix" ${audio.attribute} sourcein="${seconds(audioIn)}" sourceout="${seconds(audioOut)}" duration="${duration}"${showWave ? ' fft-size="1024"' : ""}></ef-audio>`;
  const titleTag = showTitle
    ? `<div ${timedLayerAttributes(titleLayer, selection.durationMs, "studio-title")}><span class="studio-name">${escapeHtml(title)}</span></div>`
    : "";
  const wave = showWave
    ? `<ef-waveform ${timedLayerAttributes(waveLayer, selection.durationMs, "studio-wave")} target="${idPrefix}-mix" mode="bars" color="${waveLayer.color}" duration="${duration}"></ef-waveform>`
    : "";
  const styles = `width:${width}px;height:${height}px;--studio-accent:${accent};--title-size:${Math.round(Math.min(width, height) * 0.071)}px;--lyric-size:${Math.round(Math.min(width, height) * 0.087)}px`;
  const html = `<ef-timegroup id="${idPrefix}-stage" data-studio-stage class="template-${template}" mode="fixed" duration="${duration}" fps="${FPS}" style="${styles}">${STYLE}${scripts}${audioTag}${shotMarkup(shots, selection, resolveAsset)}<div class="studio-grade"></div>${titleTag}${captions}${wave}</ef-timegroup>`;
  return { html, width, height, durationMs: selection.durationMs, fps: FPS };
}
