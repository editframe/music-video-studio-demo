import { normalizeLayerOverrides } from "./layers.mjs";

const dayMs = 24 * 60 * 60 * 1000;
const minimumSceneMs = 250;
const idPattern = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,149}$/;
const fixturePath = /^\/media\/([a-zA-Z0-9][a-zA-Z0-9_.-]{0,139})$/;
const uploadPath = /^\/api\/assets\/([a-f0-9-]{36}\.[a-z0-9]+)$/;
const formats = ["portrait", "square", "landscape"];
const motions = ["still", "push", "pan", "pull"];
const mediaExtensions = {
  audio: /\.(mp3|wav|m4a|ogg|flac)$/i,
  image: /\.(jpg|jpeg|png|webp)$/i,
  video: /\.(mp4|webm|mov)$/i,
};

function invalid(name) {
  throw new Error("Invalid shared " + name + ".");
}

function object(value, name) {
  if (!value || typeof value !== "object" || Array.isArray(value))
    invalid(name);
  return value;
}

function string(value, limit, name, empty = false) {
  if (
    typeof value !== "string" ||
    (!empty && !value.trim()) ||
    value.length > limit
  )
    invalid(name);
  return value;
}

function identifier(value, name) {
  if (
    typeof value !== "string" ||
    !idPattern.test(value) ||
    ["constructor", "prototype"].includes(value)
  ) {
    invalid(name);
  }
  return value;
}

function integer(value, minimum, maximum, name) {
  if (!Number.isInteger(value) || value < minimum || value > maximum)
    invalid(name);
  return value;
}

function select(value, options, name) {
  if (!options.includes(value)) invalid(name);
  return value;
}

function items(value, limit, name) {
  if (!Array.isArray(value) || value.length > limit) invalid(name);
  return value;
}

function boolean(value, name) {
  if (typeof value !== "boolean") invalid(name);
  return value;
}

function range(value, name = "timing") {
  const { startMs, endMs } = object(value, name);
  integer(startMs, 0, dayMs - 1, name);
  integer(endMs, startMs + 1, dayMs, name);
  return { startMs, endMs };
}

function media(raw) {
  const entries = Object.entries(object(raw, "media"));
  if (entries.length > 300) invalid("media count");
  return Object.fromEntries(
    entries.map(([id, value]) => {
      identifier(id, "media ID");
      const asset = object(value, "media");
      const { kind, src } = asset;
      const pathId =
        typeof src === "string" &&
        (fixturePath.exec(src) ?? uploadPath.exec(src))?.[1];
      if (
        pathId !== id ||
        !Object.hasOwn(mediaExtensions, kind) ||
        !mediaExtensions[kind].test(src)
      ) {
        invalid("media reference");
      }
      return [
        id,
        {
          src,
          kind,
          name: string(asset.name, 300, "media name"),
          ...(kind === "video" && asset.durationMs !== undefined
            ? {
                durationMs: integer(
                  asset.durationMs,
                  1,
                  dayMs,
                  "video duration",
                ),
              }
            : {}),
          ...(asset.byteSize !== undefined
            ? {
                byteSize: integer(
                  asset.byteSize,
                  0,
                  100 * 1024 * 1024,
                  "media size",
                ),
              }
            : {}),
        },
      ];
    }),
  );
}

function cue(value, id) {
  const row = object(value, "lyric");
  const line = {
    id,
    ...range(row, "lyric timing"),
    text: string(row.text, 240, "lyric text", true),
  };
  if (row.words !== undefined) {
    line.words = items(row.words, 150, "lyric words").map((word) => ({
      ...range(word, "word timing"),
      text: string(word.text, 80, "lyric word", true),
    }));
  }
  return line;
}

function lyrics(value) {
  const lines = items(value, 500, "lyric count").map((line, index) =>
    cue(line, identifier(line?.id ?? "cue-" + index, "lyric ID")),
  );
  if (new Set(lines.map(({ id }) => id)).size !== lines.length)
    invalid("lyric IDs");
  return lines;
}

function track(value) {
  const input = object(value, "track");
  const durationMs = integer(input.durationMs, 1000, dayMs, "audio length");
  const selection = range(input.range, "track selection");
  if (selection.endMs > durationMs) invalid("track selection");
  const peaks = items(input.peaks ?? [], 2000, "waveform size").map((peak) => {
    if (!Number.isFinite(peak) || peak < 0) invalid("waveform peak");
    return Math.min(peak, 1);
  });
  return {
    id: identifier(input.id, "track ID"),
    title: string(input.title, 200, "track title"),
    audioAssetId: identifier(input.audioAssetId, "track audio ID"),
    durationMs,
    range: selection,
    peaks,
    lyrics: lyrics(input.lyrics ?? []),
    sections: items(input.sections ?? [], 200, "track sections").map(
      (section) => {
        const timing = range(section, "section timing");
        if (timing.endMs > durationMs) invalid("section timing");
        return { label: string(section.label, 80, "section label"), ...timing };
      },
    ),
    ...(input.artist !== undefined
      ? { artist: string(input.artist, 160, "track artist", true) }
      : {}),
    ...(input.bpm !== undefined
      ? { bpm: integer(input.bpm, 1, 999, "tempo") }
      : {}),
  };
}

function scene(value, id) {
  const row = object(value, "scene");
  return {
    id,
    assetId: identifier(row.assetId, "scene media ID"),
    name: string(row.name ?? "Scene", 300, "scene name", true),
    motion: select(row.motion ?? "push", motions, "scene motion"),
    sourceStartMs: integer(row.sourceStartMs ?? 0, 0, dayMs, "source trim"),
  };
}

function look(value) {
  const input = object(value, "look");
  if (typeof input.accent !== "string" || !/^#[0-9a-f]{6}$/i.test(input.accent))
    invalid("accent");
  return {
    template: select(
      input.template,
      ["cinematic", "kinetic", "cover"],
      "visual treatment",
    ),
    accent: input.accent,
    lyrics: select(input.lyrics, ["hidden", "line", "karaoke"], "lyrics style"),
    title: boolean(input.title, "title setting"),
    lyricPosition: select(
      input.lyricPosition ?? "bottom",
      ["top", "center", "bottom"],
      "lyric position",
    ),
    overlay:
      input.waveform === true || input.overlay === "waveform"
        ? true
        : boolean(input.overlay ?? false, "waveform setting"),
  };
}

export function validateRoomState(input) {
  object(input, "room");
  const assets = media(input.assets);
  const selectedTrack = track(input.track);
  const project = object(input.project, "project");
  const layers = normalizeLayerOverrides(project.layers);
  const selection = range(project.range, "selection");
  const duration = selection.endMs - selection.startMs;
  if (duration < 1000 || duration > 240000) invalid("selection");
  const audio = object(project.audio, "mix source");
  const assetId = identifier(audio.assetId, "audio ID");
  const origin = integer(audio.projectOriginMs ?? 0, 0, dayMs, "audio origin");
  const mixDuration =
    audio.durationMs === undefined
      ? selectedTrack.durationMs
      : integer(audio.durationMs, 1000, dayMs, "mix duration");
  if (
    selectedTrack.id !== project.trackId ||
    selectedTrack.audioAssetId !== assetId ||
    assets[assetId]?.kind !== "audio" ||
    selection.startMs < origin ||
    selection.endMs - origin > mixDuration
  ) {
    invalid("mix and selection");
  }
  let cursor = selection.startMs;
  const shots = items(project.shots, 120, "scene count").map((shot) => {
    const timing = range(shot, "scene timing");
    const row = scene(shot, identifier(shot.id, "scene ID"));
    if (
      !["image", "video"].includes(assets[row.assetId]?.kind) ||
      timing.startMs !== cursor ||
      timing.endMs - cursor < minimumSceneMs
    )
      invalid("scene media or timing");
    cursor = timing.endMs;
    return { ...row, ...timing };
  });
  if (
    cursor !== selection.endMs ||
    new Set(shots.map(({ id }) => id)).size !== shots.length
  ) {
    invalid("scene coverage");
  }
  return {
    project: {
      id: identifier(project.id, "project ID"),
      title: string(project.title, 120, "project title"),
      trackId: selectedTrack.id,
      mixRevisionId: identifier(project.mixRevisionId, "mix revision ID"),
      audio: {
        assetId,
        projectOriginMs: origin,
        ...(audio.durationMs === undefined ? {} : { durationMs: mixDuration }),
      },
      range: selection,
      format: select(project.format, formats, "aspect ratio"),
      look: look(project.look),
      shots,
      lyrics: lyrics(project.lyrics ?? []),
      ...(Object.keys(layers).length ? { layers } : {}),
      ...(project.direction === undefined
        ? {}
        : {
            direction: string(
              project.direction,
              1200,
              "visual direction",
              true,
            ),
          }),
    },
    track: selectedTrack,
    assets,
  };
}

const equal = (left, right) => JSON.stringify(left) === JSON.stringify(right);

function applyFields(map, next, previous = {}) {
  for (const key of new Set([...Object.keys(next), ...Object.keys(previous)])) {
    if (!equal(next[key], previous[key])) {
      if (!Object.hasOwn(next, key)) map.delete(key);
      else map.set(key, next[key]);
    }
  }
}

function applyRows(map, next, previous, fields) {
  const old = new Map(previous.map((item) => [item.id, item]));
  for (const row of next) {
    const prior = old.get(row.id);
    const nextValues = fields(row);
    const priorValues = prior ? fields(prior) : undefined;
    if (!equal(nextValues, priorValues)) {
      const container = map.ensureMergeableMap(row.id);
      if (!prior) container.set("deleted", false);
      applyFields(container, nextValues, priorValues);
    }
    old.delete(row.id);
  }
  for (const [id] of old) map.ensureMergeableMap(id).set("deleted", true);
}

function projectFields(project) {
  if (!project) return undefined;
  const {
    id,
    title,
    trackId,
    mixRevisionId,
    audio,
    range,
    format,
    direction,
    shots,
  } = project;
  return {
    id,
    title,
    source: { trackId, mixRevisionId, audio },
    range,
    format,
    ...(direction === undefined ? {} : { direction }),
    sceneOrder: shots.map((shot) => shot.id),
  };
}

function sceneFields(row) {
  const { assetId, name, motion, sourceStartMs, startMs, endMs } = row;
  return { assetId, name, motion, sourceStartMs, durationMs: endMs - startMs };
}

function lyricFields(row) {
  const { startMs, endMs, text, words } = row;
  return {
    timing: { startMs, endMs },
    text,
    ...(words === undefined ? {} : { words }),
  };
}

export function writeRoomState(doc, input, oldState) {
  const state = validateRoomState(input);
  const previous = oldState && validateRoomState(oldState);
  if (previous && state.project.id !== previous.project.id)
    invalid("project ID");
  applyFields(
    doc.getMap("project"),
    projectFields(state.project),
    projectFields(previous?.project),
  );
  applyFields(doc.getMap("look"), state.project.look, previous?.project.look);
  const oldLayers = previous?.project.layers ?? {};
  const nextLayers = state.project.layers ?? {};
  const changedLayers = new Set([
    ...Object.keys(oldLayers),
    ...Object.keys(nextLayers),
  ]);
  for (const id of changedLayers) {
    const before = oldLayers[id] ?? {};
    const after = nextLayers[id] ?? {};
    if (equal(before, after)) continue;
    applyFields(doc.getMap("layers").ensureMergeableMap(id), after, before);
  }
  applyRows(
    doc.getMap("scenes"),
    state.project.shots,
    previous?.project.shots ?? [],
    sceneFields,
  );
  applyRows(
    doc.getMap("lyrics"),
    state.project.lyrics,
    previous?.project.lyrics ?? [],
    lyricFields,
  );
  if (!equal(state.track, previous?.track))
    doc.getMap("track").set("current", state.track);
  for (const [id, asset] of Object.entries(state.assets)) {
    if (!equal(asset, previous?.assets[id]))
      doc.getMap("assets").set(id, asset);
  }
  doc.commit({ origin: "room-edit" });
  return state;
}

function orderedScenes(project, selection, values) {
  const hinted = items(project.sceneOrder, 120, "scene order").map((id) =>
    identifier(id, "scene ID"),
  );
  if (new Set(hinted).size !== hinted.length) invalid("scene order");
  const position = new Map(hinted.map((id, index) => [id, index]));
  const rows = Object.entries(object(values, "scenes"))
    // An undone insertion can retain fields edited later by a different peer.
    // The row is eligible for projection only while its insertion marker exists.
    .filter(([, value]) => Object.hasOwn(object(value, "scene"), "deleted"))
    .map(([id, value]) => ({
      ...scene(value, identifier(id, "scene ID")),
      durationMs: integer(
        value.durationMs,
        minimumSceneMs,
        240000,
        "scene duration",
      ),
      deleted: boolean(value.deleted, "scene visibility"),
    }))
    .sort(
      (a, b) =>
        (position.get(a.id) ?? hinted.length) -
          (position.get(b.id) ?? hinted.length) ||
        (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    );
  if (rows.length === 0 || rows.length > 1000) invalid("scene history");
  const visible = rows.filter((row) => !row.deleted);
  // Two peers can independently delete the final two scenes. Retain the
  // earliest surviving record as the real editor always needs a base scene.
  const length = selection.endMs - selection.startMs;
  const active = (visible.length ? visible : rows.slice(0, 1)).slice(
    0,
    Math.min(120, Math.floor(length / minimumSceneMs)),
  );
  const available = length - active.length * minimumSceneMs;
  const original = active.reduce(
    (sum, row) => sum + row.durationMs - minimumSceneMs,
    0,
  );
  let cursor = selection.startMs;
  let weight = 0;
  return active.map(({ durationMs, deleted, ...row }, index) => {
    weight += durationMs - minimumSceneMs;
    const end =
      index === active.length - 1
        ? selection.endMs
        : selection.startMs +
          (index + 1) * minimumSceneMs +
          Math.round(
            available *
              (original ? weight / original : (index + 1) / active.length),
          );
    const result = { ...row, startMs: cursor, endMs: end };
    cursor = end;
    return result;
  });
}

export function readRoomState(doc) {
  const data = doc.toJSON();
  if (
    Object.keys(data).some(
      (key) =>
        ![
          "project",
          "look",
          "scenes",
          "lyrics",
          "track",
          "assets",
          "layers",
        ].includes(key),
    )
  ) {
    invalid("document shape");
  }
  const project = object(data.project, "project");
  const selection = range(project.range, "selection");
  if (
    selection.endMs - selection.startMs < 1000 ||
    selection.endMs - selection.startMs > 240000
  )
    invalid("selection");
  const storedLyrics = Object.entries(object(data.lyrics ?? {}, "lyrics"));
  if (storedLyrics.length > 2000) invalid("lyric history");
  const cues = storedLyrics
    .filter(([, value]) => Object.hasOwn(object(value, "lyric"), "deleted"))
    .map(([id, value]) => ({
      ...cue(
        {
          ...object(value.timing, "lyric timing"),
          text: value.text,
          words: value.words,
        },
        identifier(id, "lyric ID"),
      ),
      deleted: boolean(value.deleted, "lyric visibility"),
    }))
    .filter(({ deleted }) => !deleted)
    .map(({ deleted, ...row }) => row)
    .sort(
      (a, b) =>
        a.startMs - b.startMs || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    );
  return validateRoomState({
    track: data.track?.current,
    assets: data.assets,
    project: {
      ...project,
      ...object(project.source, "mix"),
      range: selection,
      look: data.look,
      layers: data.layers,
      lyrics: cues,
      shots: orderedScenes(project, selection, data.scenes),
    },
  });
}

export function importRoomUpdate(doc, bytes) {
  const result = doc.import(bytes);
  if (result.pending?.size) invalid("update history");
  return result;
}
