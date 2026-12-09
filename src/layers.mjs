export const layerPositions = ["top", "center", "bottom"];
export const MIN_LAYER_SCALE = 0.5;
export const MAX_LAYER_SCALE = 2;
export const MAX_LAYER_TIME_MS = 240000;

const fixedNames = { title: "Title", waveform: "Waveform" };
const widths = { title: 0.82, lyric: 0.84, waveform: 0.22 };
const alignment = { top: 0, center: 0.5, bottom: 1 };
const placement = {
  title: { top: 0.07, center: 0.5, bottom: 0.93 },
  lyric: { top: 0.26, center: 0.5, bottom: 0.87 },
  waveform: { top: 0.065, center: 0.5, bottom: 0.935 },
};
const colorPattern = /^#[a-f\d]{6}$/i;
const lyricIdPattern = /^lyric:[A-Za-z0-9][A-Za-z0-9_.:-]{0,149}$/;
const clamp = (value, minimum, maximum) =>
  Math.min(maximum, Math.max(minimum, value));

export const lyricLayerId = (cue, index) =>
  "lyric:" + (cue?.id ?? "cue-" + index);

export function isLayerId(id) {
  return Object.hasOwn(fixedNames, id) || lyricIdPattern.test(id);
}

function isAllowedField(kind, field, value) {
  switch (field) {
    case "enabled":
      return typeof value === "boolean";
    case "color":
      return typeof value === "string" && colorPattern.test(value);
    case "position":
      return layerPositions.includes(value);
    case "x":
    case "y":
      return Number.isFinite(value) && value >= 0 && value <= 1;
    case "scale":
      return (
        Number.isFinite(value) &&
        value >= MIN_LAYER_SCALE &&
        value <= MAX_LAYER_SCALE
      );
    case "startMs":
    case "endMs":
      return (
        kind !== "lyric" &&
        Number.isInteger(value) &&
        value >= 0 &&
        value <= MAX_LAYER_TIME_MS
      );
    default:
      return false;
  }
}

export function normalizeLayerOverrides(input) {
  if (input === undefined) return {};
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new Error("Invalid overlay layers.");
  const entries = Object.entries(input).flatMap(([id, fields]) => {
    if (
      !isLayerId(id) ||
      !fields ||
      typeof fields !== "object" ||
      Array.isArray(fields)
    )
      throw new Error("Invalid overlay layer.");
    const kind = Object.hasOwn(fixedNames, id) ? id : "lyric";
    const values = Object.entries(fields);
    if (values.some(([field, value]) => !isAllowedField(kind, field, value)))
      throw new Error("Invalid overlay layer field.");
    return values.length ? [[id, Object.fromEntries(values)]] : [];
  });
  if (entries.length > 1000) throw new Error("Too many overlay layers.");
  return Object.fromEntries(entries);
}

function resolveLayer(project, id, cue) {
  const kind = Object.hasOwn(fixedNames, id) ? id : "lyric";
  const look = project.look ?? {};
  const override = Object.hasOwn(project.layers ?? {}, id)
    ? project.layers[id]
    : {};
  const range = project.range;
  const duration = range.endMs - range.startMs;
  const sourceText = kind === "title" ? project.title : cue?.text;
  const text = typeof sourceText === "string" ? sourceText : "";
  const inherited =
    kind === "title"
      ? "top"
      : kind === "waveform"
        ? "bottom"
        : layerPositions.includes(look.lyricPosition)
          ? look.lyricPosition
          : "bottom";
  const position = layerPositions.includes(override.position)
    ? override.position
    : inherited;
  const defaultY =
    kind === "title" && look.template === "cover" && position === "top"
      ? 0.05
      : placement[kind][position];
  const startMs = cue ? cue.startMs - range.startMs : (override.startMs ?? 0);
  const endMs = cue ? cue.endMs - range.startMs : (override.endMs ?? duration);
  const initialEnabled =
    kind === "title"
      ? look.title !== false
      : kind === "lyric"
        ? look.lyrics !== "hidden"
        : look.waveform === true ||
          look.overlay === true ||
          look.overlay === "waveform";
  const accent = colorPattern.test(look.accent ?? "") ? look.accent : "#deff91";
  return {
    id,
    kind,
    text,
    label: fixedNames[kind] ?? (text.trim() || "Lyric"),
    startMs: clamp(startMs, 0, duration),
    endMs: clamp(endMs, 0, duration),
    enabled:
      kind === "lyric" && !initialEnabled
        ? false
        : (override.enabled ?? initialEnabled),
    position,
    x: override.x ?? 0.5,
    y: override.y ?? defaultY,
    scale: override.scale ?? 1,
    color: override.color ?? (kind === "waveform" ? accent : "#f9faff"),
  };
}

export function listLayers(project) {
  return [
    resolveLayer(project, "title"),
    ...(project.lyrics ?? []).map((cue, index) =>
      resolveLayer(project, lyricLayerId(cue, index), cue),
    ),
    resolveLayer(project, "waveform"),
  ];
}

export function readLayer(project, id) {
  if (Object.hasOwn(fixedNames, id)) return resolveLayer(project, id);
  const index = (project.lyrics ?? []).findIndex(
    (cue, i) => lyricLayerId(cue, i) === id,
  );
  return index < 0
    ? undefined
    : resolveLayer(project, id, project.lyrics[index]);
}

export function visibleLayersAt(project, timeMs) {
  const layers = listLayers(project).filter(
    (layer) =>
      layer.enabled &&
      layer.startMs < layer.endMs &&
      (layer.kind !== "lyric" || project.look.lyrics !== "hidden") &&
      (layer.kind === "waveform" || layer.text.trim()),
  );
  let latest;
  for (const layer of layers) {
    if (
      layer.kind === "lyric" &&
      layer.startMs <= timeMs &&
      (!latest || layer.startMs >= latest.startMs)
    )
      latest = layer;
  }
  return layers.filter(
    (layer) =>
      layer.startMs <= timeMs &&
      timeMs < layer.endMs &&
      (layer.kind !== "lyric" || layer === latest),
  );
}

export function layerLayout(layer) {
  return {
    width: widths[layer.kind],
    verticalAnchor: alignment[layer.position],
  };
}

function estimateWrappedLines(project, layer, width) {
  const shortOverWidth = project.format === "landscape" ? 9 / 16 : 1;
  const emRatio =
    layer.kind === "title"
      ? 0.071 * shortOverWidth
      : 0.087 *
        shortOverWidth *
        (project.look?.template === "kinetic" ? 1.12 : 1);
  const boxEm = width / emRatio;
  const raw = layer.text ?? "";
  return Math.max(
    1,
    raw.split("\n").reduce((total, paragraph) => {
      const trimmed = paragraph.trim();
      if (!trimmed) return total + 1;
      const upperRatio =
        trimmed.replace(/[^A-Z]/g, "").length / Math.max(1, trimmed.length);
      const glyphEm = 0.54 + upperRatio * 0.14;
      const capacity = Math.max(6, Math.floor((boxEm * 0.86) / glyphEm));
      return total + Math.max(1, Math.ceil(trimmed.length / capacity));
    }, 0),
  );
}

export function layerBox(project, layer) {
  const { width, verticalAnchor } = layerLayout(layer);
  const shortSide = project.format === "portrait" ? 9 / 16 : 1;
  const lineCount =
    layer.kind === "waveform"
      ? 1
      : estimateWrappedLines(project, layer, width);
  const height =
    layer.kind === "waveform"
      ? 0.031
      : layer.kind === "title"
        ? 0.071 * shortSide * (lineCount + 0.55)
        : 0.087 *
          shortSide *
          lineCount *
          1.11 *
          (project.look?.template === "kinetic" ? 1.12 : 1);
  return {
    left: layer.x - (width * layer.scale) / 2,
    top: layer.y - height * layer.scale * verticalAnchor,
    width: width * layer.scale,
    height: height * layer.scale,
  };
}

export function updateLayer(project, id, patch) {
  const layer = readLayer(project, id);
  if (!layer) return project;
  const { startMs, endMs, ...appearance } = patch;
  const original = project.layers?.[id] ?? {};
  const overrides = { ...original };
  if (layer.kind !== "lyric") {
    for (const field of ["startMs", "endMs"]) {
      if (Object.hasOwn(patch, field)) appearance[field] = patch[field];
    }
  }
  for (const [key, value] of Object.entries(appearance)) {
    if (value === undefined || value === null) delete overrides[key];
    else if (isAllowedField(layer.kind, key, value)) overrides[key] = value;
  }
  const keys = new Set([...Object.keys(original), ...Object.keys(overrides)]);
  let next = project;
  if ([...keys].some((key) => original[key] !== overrides[key])) {
    const layers = { ...project.layers };
    if (Object.keys(overrides).length) layers[id] = overrides;
    else delete layers[id];
    next = { ...project };
    if (Object.keys(layers).length) next.layers = layers;
    else delete next.layers;
  }
  if (
    layer.kind !== "lyric" ||
    (!Number.isFinite(startMs) && !Number.isFinite(endMs))
  )
    return next;
  const startOffset = project.range.startMs;
  const duration = project.range.endMs - startOffset;
  const lyrics = project.lyrics.map((cue, index) => {
    if (lyricLayerId(cue, index) !== id) return cue;
    const start = Number.isFinite(startMs)
      ? startOffset + clamp(Math.round(startMs), 0, duration - 1)
      : cue.startMs;
    const end = Number.isFinite(endMs)
      ? startOffset +
        clamp(Math.round(endMs), start - startOffset + 1, duration)
      : cue.endMs;
    const nextStart = Math.min(start, end - 1);
    if (nextStart === cue.startMs && end === cue.endMs) return cue;
    const shift = nextStart - cue.startMs;
    const moved = shift === end - cue.endMs;
    return {
      ...cue,
      startMs: nextStart,
      endMs: end,
      ...(moved && cue.words
        ? {
            words: cue.words
              .map((word) => ({
                ...word,
                startMs: Math.max(0, word.startMs + shift),
                endMs: word.endMs + shift,
              }))
              .filter((word) => word.endMs > word.startMs),
          }
        : {}),
    };
  });
  return { ...next, lyrics };
}
