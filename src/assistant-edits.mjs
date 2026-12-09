import { art, changeRange, formats, styles } from "./studio.mjs";
import {
  layerPositions as POSITIONS,
  lyricLayerId,
  readLayer,
  updateLayer,
} from "./layers.mjs";

const FORMAT_NAMES = Object.keys(formats);
const TEMPLATES = Object.keys(styles);
const MODES = ["line", "karaoke", "hidden"];
const MOTIONS = ["still", "push", "pull", "pan"];
const OVERLAYS = ["title", "waveform"];
const MAX_TIME_MS = 24 * 60 * 60 * 1000;
const MAX_RANGE_MS = 4 * 60 * 1000;

const VALUE_EDITS = {
  set_format: { label: "Canvas", field: "format", rule: FORMAT_NAMES },
  set_lyrics: { label: "Lyrics mode", look: "lyrics", rule: MODES },
  set_lyric_position: {
    label: "Project lyric position",
    look: "lyricPosition",
    rule: POSITIONS,
  },
  set_accent: { label: "Accent", look: "accent", rule: "color" },
  set_title: { label: "Title", field: "title", rule: "text" },
  set_title_visible: {
    label: "Title visibility",
    look: "title",
    layer: "title",
    rule: "boolean",
  },
  set_waveform: {
    label: "Waveform",
    look: "overlay",
    layer: "waveform",
    rule: "boolean",
  },
  set_template: { label: "Layout", look: "template", rule: TEMPLATES },
};

const LEGACY_LYRIC_FIELDS = ["startMs", "endMs", "value"];
const EDIT_FIELDS = {
  ...Object.fromEntries(
    Object.keys(VALUE_EDITS).map((type) => [type, ["value"]]),
  ),
  set_range: ["startMs", "endMs"],
  set_shot_motion: ["shotId", "value"],
  replace_shot_artwork: ["shotId", "assetId"],
  set_lyric_text: ["cueId", "value"],
  set_cue_position: ["cueId", "value"],
  set_overlay_position: ["layerId", "value"],
};

export const MAX_ASSISTANT_EDITS = 8;

function editSchema(type, fields) {
  const rules = {
    set_shot_motion: MOTIONS,
    set_cue_position: POSITIONS,
    set_overlay_position: POSITIONS,
  };
  const rule = rules[type] ?? VALUE_EDITS[type]?.rule;
  const schemas = {
    value: Array.isArray(rule)
      ? { type: "string", enum: rule }
      : { type: rule === "boolean" ? "boolean" : "string" },
    shotId: { type: "string" },
    cueId: { type: "string" },
    layerId: { type: "string", enum: OVERLAYS },
    assetId: { type: "string" },
    startMs: { type: "integer" },
    endMs: { type: "integer" },
  };
  return {
    type: "object",
    properties: {
      type: { type: "string", enum: [type] },
      ...Object.fromEntries(fields.map((field) => [field, schemas[field]])),
    },
    required: ["type", ...fields],
    additionalProperties: false,
  };
}

export const ASSISTANT_PROPOSAL_SCHEMA = {
  type: "object",
  properties: {
    message: { type: "string", description: "A short plain-text explanation." },
    operations: {
      type: "array",
      maxItems: MAX_ASSISTANT_EDITS,
      items: {
        anyOf: [
          ...Object.entries(EDIT_FIELDS).map(([type, fields]) =>
            editSchema(type, fields),
          ),
          editSchema("set_lyric_text", LEGACY_LYRIC_FIELDS),
        ],
      },
    },
  },
  required: ["message", "operations"],
  additionalProperties: false,
};

export function isRecord(value) {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function safeText(value, max, field) {
  if (typeof value !== "string" || !value.trim() || value.length > max) {
    throw new Error(`Enter ${field} between 1 and ${max} characters.`);
  }
  return value.trim();
}

function timelineTime(value) {
  return Number.isSafeInteger(value) && value >= 0 && value <= MAX_TIME_MS;
}

function assertSpan(startMs, endMs) {
  if (!timelineTime(startMs) || !timelineTime(endMs) || startMs >= endMs) {
    throw new Error(
      "The edit needs an increasing project-time range in milliseconds.",
    );
  }
}

function readEdit(input) {
  if (!isRecord(input) || !Object.hasOwn(EDIT_FIELDS, input.type)) {
    throw new Error("This assistant edit is unsupported.");
  }
  const { type, value } = input;
  const fields =
    type === "set_lyric_text" && !Object.hasOwn(input, "cueId")
      ? LEGACY_LYRIC_FIELDS
      : EDIT_FIELDS[type];
  if (
    Object.keys(input).some((key) => key !== "type" && !fields.includes(key)) ||
    fields.some((key) => !Object.hasOwn(input, key))
  ) {
    throw new Error("The assistant edit fields do not match its type.");
  }

  if (Object.hasOwn(VALUE_EDITS, type)) {
    const { rule } = VALUE_EDITS[type];
    if (rule === "text")
      return { type, value: safeText(value, 120, "a title") };
    if (
      rule === "color" &&
      typeof value === "string" &&
      /^#[0-9a-f]{6}$/i.test(value)
    ) {
      return { type, value: value.toLowerCase() };
    }
    if (
      (rule === "boolean" && typeof value === "boolean") ||
      (Array.isArray(rule) && rule.includes(value))
    ) {
      return { type, value };
    }
    throw new Error("The assistant proposed an unsupported editor setting.");
  }

  switch (type) {
    case "set_range":
      assertSpan(input.startMs, input.endMs);
      return { type, startMs: input.startMs, endMs: input.endMs };
    case "set_shot_motion":
      if (!MOTIONS.includes(value))
        throw new Error("The assistant proposed an unsupported shot motion.");
      return { type, value, shotId: safeText(input.shotId, 150, "a shot ID") };
    case "replace_shot_artwork":
      return {
        type,
        shotId: safeText(input.shotId, 150, "a shot ID"),
        assetId: safeText(input.assetId, 200, "an artwork ID"),
      };
    case "set_lyric_text": {
      const text = safeText(value, 240, "a lyric line");
      if (Object.hasOwn(input, "cueId")) {
        return {
          type,
          cueId: safeText(input.cueId, 150, "a lyric cue ID"),
          value: text,
        };
      }
      assertSpan(input.startMs, input.endMs);
      return { type, startMs: input.startMs, endMs: input.endMs, value: text };
    }
    case "set_cue_position":
      if (!POSITIONS.includes(value))
        throw new Error(
          "The assistant proposed an unsupported lyric position.",
        );
      return {
        type,
        cueId: safeText(input.cueId, 150, "a lyric cue ID"),
        value,
      };
    case "set_overlay_position":
      if (!OVERLAYS.includes(input.layerId) || !POSITIONS.includes(value)) {
        throw new Error(
          "The assistant proposed an unsupported overlay or position.",
        );
      }
      return { type, layerId: input.layerId, value };
    default:
      throw new Error("This assistant edit is unsupported.");
  }
}

export function readAssistantProposal(value) {
  if (
    !isRecord(value) ||
    Object.keys(value).some((key) => !["message", "operations"].includes(key))
  ) {
    throw new Error("The assistant did not return a valid edit proposal.");
  }
  if (
    !Array.isArray(value.operations) ||
    value.operations.length > MAX_ASSISTANT_EDITS
  ) {
    throw new Error("The assistant proposal has an invalid operation list.");
  }
  return {
    message: safeText(value.message, 1500, "a proposal explanation"),
    operations: value.operations.map(readEdit),
  };
}

function targetShot(project, id) {
  const targets = project.shots.filter((shot) => shot.id === id);
  if (targets.length !== 1)
    throw new Error("The targeted shot has changed. Ask for a new proposal.");
  return targets[0];
}

function updateShot(project, id, changes) {
  const target = targetShot(project, id);
  return {
    ...project,
    shots: project.shots.map((shot) =>
      shot === target ? { ...shot, ...changes } : shot,
    ),
  };
}

function targetLyric(project, { cueId, startMs, endMs }) {
  const matches =
    cueId !== undefined
      ? (cue) => cue.id === cueId
      : (cue) => cue.startMs === startMs && cue.endMs === endMs;
  const targets = project.lyrics.filter(matches);
  if (targets.length !== 1) {
    throw new Error(
      "The targeted lyric line has changed. Ask for a new proposal.",
    );
  }
  return targets[0];
}

function updateLyric(project, op) {
  const target = targetLyric(project, op);
  if (target.text === op.value) return project;
  return {
    ...project,
    lyrics: project.lyrics.map((cue) => {
      if (cue !== target) return cue;
      // A replacement line has no original word alignment.
      const { words, ...timing } = cue;
      return { ...timing, text: op.value };
    }),
  };
}

function setRange(project, op, trackDurationMs, assets) {
  const audioOrigin = project.audio?.projectOriginMs ?? 0;
  const audioEnd =
    timelineTime(project.audio?.durationMs) && timelineTime(audioOrigin)
      ? audioOrigin + project.audio.durationMs
      : null;
  const trackEnd = timelineTime(trackDurationMs) ? trackDurationMs : null;
  const upper = Math.min(audioEnd ?? MAX_TIME_MS, trackEnd ?? MAX_TIME_MS);
  const limit = upper === MAX_TIME_MS ? project.range.endMs : upper;
  const duration = op.endMs - op.startMs;
  if (
    project.shots.length === 0 ||
    op.startMs < audioOrigin ||
    op.endMs > limit ||
    duration < 1000 ||
    duration > MAX_RANGE_MS
  ) {
    throw new Error(
      "Choose a 1-second to 4-minute range within the available mix.",
    );
  }
  return changeRange(project, op, limit, assets);
}

function applyEdit(project, op, options) {
  const look = project.look;
  const setting = VALUE_EDITS[op.type];
  if (
    setting?.layer &&
    project.layers?.[setting.layer]?.enabled !== undefined
  ) {
    return updateLayer(project, setting.layer, { enabled: op.value });
  }
  if (op.type === "set_waveform") {
    const nextLook = { ...look, overlay: op.value };
    delete nextLook.waveform;
    return { ...project, look: nextLook };
  }
  if (setting) {
    return setting.look
      ? { ...project, look: { ...look, [setting.look]: op.value } }
      : { ...project, [setting.field]: op.value };
  }
  switch (op.type) {
    case "set_shot_motion":
      return updateShot(project, op.shotId, { motion: op.value });
    case "replace_shot_artwork": {
      const item = Object.hasOwn(options.assets ?? {}, op.assetId)
        ? options.assets[op.assetId]
        : Object.hasOwn(art, op.assetId)
          ? art[op.assetId]
          : undefined;
      if (item?.kind !== "image" && item?.kind !== "video")
        throw new Error("The proposed artwork is unavailable.");
      const shot = targetShot(project, op.shotId);
      if (
        item.kind === "video" &&
        Number.isFinite(item.durationMs) &&
        item.durationMs + 34 < shot.endMs - shot.startMs
      ) {
        throw new Error("The proposed video clip is shorter than this scene.");
      }
      return updateShot(project, op.shotId, {
        assetId: op.assetId,
        name: item.name || (item.kind === "video" ? "Clip" : "Artwork"),
        sourceStartMs: 0,
        ...(item.kind === "video" ? { motion: "still" } : {}),
      });
    }
    case "set_lyric_text":
      return updateLyric(project, op);
    case "set_cue_position": {
      const cue = targetLyric(project, op);
      const layerId = lyricLayerId(cue, project.lyrics.indexOf(cue));
      return updateLayer(project, layerId, {
        position: op.value,
        y: undefined,
      });
    }
    case "set_overlay_position":
      return updateLayer(project, op.layerId, {
        position: op.value,
        y: undefined,
      });
    case "set_range":
      return setRange(project, op, options.trackDurationMs, options.assets);
    default:
      throw new Error("This assistant edit is unsupported.");
  }
}

function assertProject(project) {
  if (
    !isRecord(project) ||
    !isRecord(project.range) ||
    !Array.isArray(project.shots) ||
    !Array.isArray(project.lyrics)
  ) {
    throw new Error("Open an editable studio project first.");
  }
}

function readOperations(operations) {
  if (!Array.isArray(operations) || operations.length > MAX_ASSISTANT_EDITS) {
    throw new Error("The assistant proposal has an invalid operation list.");
  }
  return operations.map(readEdit);
}

export function applyAssistantEdits(project, operations, options = {}) {
  assertProject(project);
  return readOperations(operations).reduce(
    (current, op) => applyEdit(current, op, options),
    project,
  );
}

function positionLabel(position) {
  return position.charAt(0).toUpperCase() + position.slice(1);
}

function formatSetting(type, value) {
  switch (type) {
    case "set_format":
      return formats[value]?.label ?? "Portrait";
    case "set_template":
      return styles[value]?.name ?? styles.cinematic.name;
    case "set_title_visible":
    case "set_waveform":
      return value ? "Shown" : "Hidden";
    case "set_lyrics":
    case "set_lyric_position":
      return positionLabel(value);
    default:
      return value || "None";
  }
}

function readSetting(project, type, setting) {
  const look = project.look ?? {};
  if (setting.layer) return readLayer(project, setting.layer).enabled;
  switch (type) {
    case "set_lyric_position":
      return look.lyricPosition ?? "bottom";
    case "set_lyrics":
      return look.lyrics ?? "line";
    default:
      return setting.look ? look[setting.look] : project[setting.field];
  }
}

function seconds(ms) {
  return `${ms / 1000} s`;
}

function layerPositionState(project, id) {
  const layer = readLayer(project, id);
  const { position, y } = project.layers?.[id] ?? {};
  const inheritsPosition = position === undefined && y === undefined;
  const isLyric = layer.kind === "lyric";
  const suffix = isLyric ? " (project default)" : " (default)";
  const text =
    y !== undefined
      ? "Custom"
      : positionLabel(layer.position) + (inheritsPosition ? suffix : "");
  return {
    key: `layer_position:${id}`,
    label: isLyric ? "Lyric line position" : `${layer.label} position`,
    value: [position, y, inheritsPosition ? layer.position : undefined],
    text,
  };
}

function editState(project, op) {
  const setting = VALUE_EDITS[op.type];
  if (setting) {
    const value = readSetting(project, op.type, setting);
    return {
      key: op.type,
      label: setting.label,
      value,
      text: formatSetting(op.type, value),
    };
  }
  switch (op.type) {
    case "set_range": {
      const { startMs, endMs } = project.range;
      return {
        key: op.type,
        label: "Export range",
        value: [startMs, endMs],
        text: `${seconds(startMs)} to ${seconds(endMs)}`,
      };
    }
    case "set_shot_motion": {
      const shot = targetShot(project, op.shotId);
      return {
        key: `${op.type}:${shot.id}`,
        label: `${shot.name || "Scene"} motion`,
        value: shot.motion,
        text: positionLabel(shot.motion ?? "still"),
      };
    }
    case "replace_shot_artwork": {
      const shot = targetShot(project, op.shotId);
      const name = shot.name || "Scene artwork";
      const text = shot.sourceStartMs
        ? `${name} (source starts at ${seconds(shot.sourceStartMs)})`
        : name;
      return {
        key: `${op.type}:${shot.id}`,
        label: "Scene artwork",
        value: [shot.assetId, shot.name, shot.sourceStartMs ?? 0],
        text,
      };
    }
    case "set_lyric_text": {
      const cue = targetLyric(project, op);
      return {
        key: `${op.type}:${cue.id ?? cue.startMs}`,
        label: "Lyric text",
        value: cue.text,
        text: cue.text || "Empty",
      };
    }
    case "set_cue_position": {
      const cue = targetLyric(project, op);
      const id = lyricLayerId(cue, project.lyrics.indexOf(cue));
      return layerPositionState(project, id);
    }
    case "set_overlay_position":
      return layerPositionState(project, op.layerId);
    default:
      throw new Error("This assistant edit is unsupported.");
  }
}

const equalValues = (left, right) =>
  JSON.stringify(left) === JSON.stringify(right);

function stableOperation(project, op) {
  if (op.type !== "set_lyric_text" || op.cueId !== undefined) return op;
  const cue = targetLyric(project, op);
  return cue.id ? { type: op.type, cueId: cue.id, value: op.value } : op;
}

export function previewAssistantEdits(snapshot, operations, options = {}) {
  assertProject(snapshot);
  let next = snapshot;
  const rows = new Map();
  for (const operation of readOperations(operations)) {
    const op = stableOperation(next, operation);
    const before = editState(next, op);
    next = applyEdit(next, op, options);
    const after = editState(next, op);
    rows.set(before.key, {
      before: rows.get(before.key)?.before ?? before,
      after,
    });
  }
  const changes = [...rows.values()].flatMap(({ before, after }) => {
    if (equalValues(before.value, after.value)) return [];
    const sameName = before.text === after.text;
    return [
      {
        label: before.label,
        before: sameName ? `${before.text} (current)` : before.text,
        after: sameName ? `${after.text} (proposed)` : after.text,
      },
    ];
  });
  if (snapshot.shots.length !== next.shots.length) {
    changes.push({
      label: "Scenes in range",
      before: String(snapshot.shots.length),
      after: String(next.shots.length),
    });
  }
  return { next, changes };
}

function wordTimes(cue, shift = 0) {
  return cue.words?.map((word) => [
    word.text,
    word.startMs + shift,
    word.endMs + shift,
  ]);
}

function matchingAlignment(before, current) {
  const liveWords = wordTimes(current);
  const shift = current.startMs - before.startMs;
  return (
    equalValues(wordTimes(before), liveWords) ||
    equalValues(wordTimes(before, shift), liveWords)
  );
}

function rangeDependencies(project, retainedScenes) {
  const { trackId, mixRevisionId, audio, shots } = project;
  return [
    trackId,
    mixRevisionId,
    audio?.assetId,
    audio?.projectOriginMs ?? 0,
    audio?.durationMs,
    shots.map((shot, index) => [
      shot.id,
      shot.startMs,
      shot.endMs,
      ...(index < retainedScenes
        ? []
        : [shot.assetId, shot.motion, shot.name, shot.sourceStartMs]),
    ]),
  ];
}

function matchingDependencies(baseline, current, next, op) {
  switch (op.type) {
    case "set_range":
      return equalValues(
        rangeDependencies(baseline, next.shots.length),
        rangeDependencies(current, next.shots.length),
      );
    case "set_shot_motion":
      return (
        targetShot(baseline, op.shotId).assetId ===
        targetShot(current, op.shotId).assetId
      );
    case "set_lyric_text": {
      const beforeCue = targetLyric(baseline, op);
      const currentCue = targetLyric(current, op);
      return (
        beforeCue.id === currentCue.id &&
        matchingAlignment(beforeCue, currentCue)
      );
    }
    default:
      return true;
  }
}

export function applyScopedAssistantEdits(
  current,
  snapshot,
  operations,
  options = {},
) {
  assertProject(current);
  assertProject(snapshot);
  if (current.id !== snapshot.id)
    throw new Error("The project changed. Ask for a new proposal.");
  let baseline = snapshot;
  let result = current;
  for (const operation of readOperations(operations)) {
    const op = stableOperation(baseline, operation);
    const before = editState(baseline, op);
    const next = applyEdit(baseline, op, options);
    const after = editState(next, op);
    if (!equalValues(before.value, after.value)) {
      if (
        !equalValues(before.value, editState(result, op).value) ||
        !matchingDependencies(baseline, result, next, op)
      ) {
        throw new Error(
          `${before.label} changed after this suggestion. Ask for a new proposal.`,
        );
      }
      result = applyEdit(result, op, options);
    }
    baseline = next;
  }
  return result;
}

export function describeAssistantEdit(operation) {
  const op = readEdit(operation);
  switch (op.type) {
    case "set_format":
      return `Canvas · ${formats[op.value].label}`;
    case "set_lyrics":
      return `Lyrics · ${op.value === "hidden" ? "Hidden" : op.value}`;
    case "set_lyric_position":
      return `Lyric position · ${op.value}`;
    case "set_accent":
      return `Accent · ${op.value}`;
    case "set_title":
      return `Title · ${op.value}`;
    case "set_title_visible":
      return op.value ? "Show title" : "Hide title";
    case "set_waveform":
      return op.value ? "Show waveform" : "Hide waveform";
    case "set_template":
      return `Layout · ${styles[op.value].name}`;
    case "set_shot_motion":
      return `Shot motion · ${op.value}`;
    case "replace_shot_artwork":
      return "Replace shot artwork";
    case "set_range":
      return `Range · ${op.startMs / 1000}–${op.endMs / 1000} s`;
    case "set_lyric_text":
      return `Lyric · ${op.value}`;
    case "set_cue_position":
      return `Lyric line position · ${op.value}`;
    case "set_overlay_position":
      return `${positionLabel(op.layerId)} position · ${op.value}`;
    default:
      throw new Error("This assistant edit is unsupported.");
  }
}
