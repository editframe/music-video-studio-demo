import { FORMATS, MAX_RENDER_MS } from "./composition.mjs";

export const formats = {
  portrait: { ...FORMATS.portrait, label: "9:16 Portrait", ratio: "9:16" },
  square: { ...FORMATS.square, label: "1:1 Square", ratio: "1:1" },
  landscape: { ...FORMATS.landscape, label: "16:9 Landscape", ratio: "16:9" },
};

export const styles = {
  cinematic: {
    name: "After Hours",
    label: "Cinematic fades",
    accent: "#bea5ff",
    assets: ["night-platform.jpg", "signal-tunnel.jpg", "night-platform.jpg"],
    motions: ["push", "pan", "pull"],
  },
  kinetic: {
    name: "Pulse",
    label: "Bold type and rhythm",
    accent: "#856bff",
    assets: ["signal-tunnel.jpg", "night-platform.jpg", "signal-tunnel.jpg"],
    motions: ["push", "pull", "push"],
  },
  cover: {
    name: "Stillwater",
    label: "Slow-moving artwork",
    accent: "#a5e4ef",
    assets: ["glass-tides.jpg", "night-platform.jpg", "glass-tides.jpg"],
    motions: ["pull", "still", "pan"],
  },
};

export const art = {
  "night-platform.jpg": {
    name: "Night Platform",
    src: "/media/night-platform.jpg",
    kind: "image",
  },
  "signal-tunnel.jpg": {
    name: "Signal Tunnel",
    src: "/media/signal-tunnel.jpg",
    kind: "image",
  },
  "glass-tides.jpg": {
    name: "Glass Tides",
    src: "/media/glass-tides.jpg",
    kind: "image",
  },
};

export const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const minShotMs = 250;
const minMixMs = 1000;
const id = () => globalThis.crypto.randomUUID();

function makeShots(range, assets, motions) {
  const duration = range.endMs - range.startMs;
  const count = Math.min(
    assets.length,
    Math.max(1, Math.floor(duration / minShotMs)),
  );
  const cuts = Array.from(
    { length: count + 1 },
    (_, i) => range.startMs + Math.round((i * duration) / count),
  );
  return assets.slice(0, count).map((assetId, i) => ({
    id: id(),
    assetId,
    name: art[assetId]?.name ?? "Scene",
    startMs: cuts[i],
    endMs: cuts[i + 1],
    motion: motions[i],
    sourceStartMs: 0,
  }));
}

function trackCues(track) {
  return (track.lyrics ?? []).map((cue, index) => ({
    ...structuredClone(cue),
    id: cue.id ?? `${track.id}-cue-${index}`,
  }));
}

function hasWordTimedLyrics(cues) {
  return Array.isArray(cues) && cues.some((cue) => cue?.words?.length > 0);
}

export function useMasterTrack(project, track) {
  const durationFromProject = project.range.endMs - project.range.startMs;
  const fits = project.range.endMs <= track.durationMs;
  const range = fits
    ? project.range
    : {
        startMs: 0,
        endMs: Math.min(durationFromProject, track.durationMs),
      };
  const lyrics = trackCues(track);
  const resized = changeRange(
    project,
    range,
    track.durationMs,
    {},
    { fitAll: true },
  );
  return {
    ...resized,
    trackId: track.id,
    mixRevisionId: `${track.id}-01`,
    audio: {
      assetId: track.audioAssetId,
      projectOriginMs: 0,
      durationMs: track.durationMs,
    },
    lyrics,
    ...(hasWordTimedLyrics(lyrics) && resized.look?.lyrics === "line"
      ? { look: { ...resized.look, lyrics: "karaoke" } }
      : {}),
  };
}

export function createProject(
  track,
  template = track.id === "glass-tides" ? "cover" : "cinematic",
) {
  const style = styles[template];
  return {
    id: id(),
    title: track.title,
    trackId: track.id,
    mixRevisionId: `${track.id}-01`,
    audio: {
      assetId: track.audioAssetId,
      projectOriginMs: 0,
      durationMs: track.durationMs,
    },
    range: { ...track.range },
    lyrics: trackCues(track),
    format: "portrait",
    shots: makeShots(track.range, style.assets, style.motions),
    look: {
      accent: style.accent,
      lyrics: "line",
      template,
      title: true,
      lyricPosition: "bottom",
      overlay: false,
    },
  };
}

export function applyTreatment(
  project,
  direction,
  template = project.look.template,
) {
  const style = styles[template];
  const tone = direction.toLowerCase();
  const artwork = /sea|ocean|tide|water|coast/.test(tone)
    ? "glass-tides.jpg"
    : /metro|tunnel|subway/.test(tone)
      ? "signal-tunnel.jpg"
      : /night|station|rail|train/.test(tone)
        ? "night-platform.jpg"
        : null;
  const accent = /violet|purple/.test(tone)
    ? "#856bff"
    : /warm|amber|gold/.test(tone)
      ? "#ffbb7c"
      : /blue|cold|cyan/.test(tone)
        ? "#a5e4ef"
        : style.accent;
  const motion = /pull|pull back|slow wide/.test(tone)
    ? "pull"
    : /hold|still|static/.test(tone)
      ? "still"
      : /push|zoom/.test(tone)
        ? "push"
        : null;
  const assets = artwork
    ? [artwork, ...style.assets.filter((item) => item !== artwork)].slice(0, 3)
    : style.assets;
  return {
    ...project,
    direction: direction.trim(),
    shots: makeShots(
      project.range,
      assets,
      motion ? assets.map(() => motion) : style.motions,
    ),
    look: { ...project.look, accent, template },
  };
}

function alignShots(shots, startMs) {
  let cursor = startMs;
  return shots.map((shot) => {
    const start = cursor;
    cursor += shot.endMs - shot.startMs;
    return { ...shot, startMs: start, endMs: cursor };
  });
}

function fallbackArtworkId(project) {
  const style = styles[project.look?.template] ?? styles.cinematic;
  return style.assets[0] ?? "night-platform.jpg";
}

function makeFillerShot(project, startMs, endMs) {
  const assetId = fallbackArtworkId(project);
  return {
    id: id(),
    assetId,
    name: art[assetId]?.name ?? "Scene",
    startMs,
    endMs,
    motion: "push",
    sourceStartMs: 0,
  };
}

function fitRangeProportionally(project, startMs, endMs) {
  const maxShots = Math.max(1, Math.floor((endMs - startMs) / minShotMs));
  const shots = project.shots.slice(0, maxShots);
  if (!shots.length) {
    return {
      ...project,
      range: { startMs, endMs },
      shots: [makeFillerShot(project, startMs, endMs)],
    };
  }
  const oldDuration = Math.max(1, shots.at(-1).endMs - shots[0].startMs);
  let cursor = startMs;
  return {
    ...project,
    range: { startMs, endMs },
    shots: shots.map((shot, i) => {
      const start = cursor;
      const remaining = shots.length - i - 1;
      const ideal =
        startMs +
        Math.round(
          ((shot.endMs - shots[0].startMs) * (endMs - startMs)) / oldDuration,
        );
      cursor = remaining
        ? clamp(ideal, start + minShotMs, endMs - remaining * minShotMs)
        : endMs;
      return { ...shot, startMs: start, endMs: cursor };
    }),
  };
}

export function changeRange(
  project,
  range,
  trackDurationMs,
  assets = {},
  { fitAll = false } = {},
) {
  const startMs = clamp(
    Math.round(range.startMs),
    0,
    Math.max(0, trackDurationMs - minMixMs),
  );
  const endMs = clamp(
    Math.round(range.endMs),
    Math.min(trackDurationMs, startMs + minMixMs),
    Math.min(trackDurationMs, startMs + MAX_RENDER_MS),
  );
  if (startMs === project.range.startMs && endMs === project.range.endMs)
    return project;
  const overlapMs =
    Math.min(endMs, project.range.endMs) -
    Math.max(startMs, project.range.startMs);
  if (fitAll || !project.shots.length || overlapMs < minShotMs) {
    return fitRangeProportionally(project, startMs, endMs);
  }

  let kept = project.shots
    .filter((shot) => shot.endMs > startMs && shot.startMs < endMs)
    .map((shot) => ({ ...shot }));
  if (!kept.length) return fitRangeProportionally(project, startMs, endMs);

  while (kept.length > 1 && kept[0].endMs - startMs < minShotMs) {
    const next = kept[1];
    const pullBack = next.startMs - startMs;
    kept.shift();
    kept[0] = {
      ...next,
      startMs,
      sourceStartMs: Math.max(0, (next.sourceStartMs ?? 0) - pullBack),
    };
  }
  while (kept.length > 1 && endMs - kept.at(-1).startMs < minShotMs) {
    kept.pop();
    kept[kept.length - 1] = { ...kept.at(-1), endMs };
  }

  const first = kept[0];
  if (startMs >= first.startMs) {
    kept[0] = {
      ...first,
      startMs,
      sourceStartMs: (first.sourceStartMs ?? 0) + (startMs - first.startMs),
    };
  } else {
    const firstAsset = assets[first.assetId];
    const preRoll = first.sourceStartMs ?? 0;
    const earliestVideoStart = first.startMs - preRoll;
    if (
      firstAsset?.kind === "video" &&
      startMs < earliestVideoStart &&
      earliestVideoStart - startMs >= minShotMs &&
      kept.length < 120
    ) {
      kept[0] = { ...first, startMs: earliestVideoStart, sourceStartMs: 0 };
      kept.unshift(makeFillerShot(project, startMs, earliestVideoStart));
    } else {
      kept[0] = {
        ...first,
        startMs,
        sourceStartMs: Math.max(0, preRoll - (first.startMs - startMs)),
      };
    }
  }

  const last = kept.at(-1);
  if (endMs <= last.endMs) {
    kept[kept.length - 1] = { ...last, endMs };
  } else {
    const lastAsset = assets[last.assetId];
    const videoCap =
      lastAsset?.kind === "video" && Number.isFinite(lastAsset.durationMs)
        ? Math.max(
            last.endMs,
            last.startMs +
              Math.floor(lastAsset.durationMs) -
              (last.sourceStartMs ?? 0),
          )
        : Infinity;
    if (endMs - videoCap >= minShotMs && kept.length < 120) {
      kept[kept.length - 1] = { ...last, endMs: videoCap };
      kept.push(makeFillerShot(project, videoCap, endMs));
    } else {
      kept[kept.length - 1] = { ...last, endMs };
    }
  }

  const maxShots = Math.max(
    1,
    Math.min(120, Math.floor((endMs - startMs) / minShotMs)),
  );
  if (kept.length > maxShots) kept = kept.slice(0, maxShots);
  let cursor = startMs;
  const normalized = kept.map((shot, i) => {
    const remaining = kept.length - i - 1;
    const start = cursor;
    cursor = remaining
      ? clamp(shot.endMs, start + minShotMs, endMs - remaining * minShotMs)
      : endMs;
    return { ...shot, startMs: start, endMs: cursor };
  });
  return { ...project, range: { startMs, endMs }, shots: normalized };
}

export function splitShot(project, shotId, atMs) {
  return {
    ...project,
    shots: project.shots.flatMap((shot) => {
      if (
        shot.id !== shotId ||
        atMs < shot.startMs + minShotMs ||
        atMs > shot.endMs - minShotMs
      )
        return [shot];
      return [
        { ...shot, endMs: atMs },
        {
          ...shot,
          id: id(),
          startMs: atMs,
          sourceStartMs: shot.sourceStartMs + atMs - shot.startMs,
        },
      ];
    }),
  };
}

export function slideMixRange(project, deltaMs, trackDurationMs) {
  const length = project.range.endMs - project.range.startMs;
  const startMs = clamp(
    project.range.startMs + Math.round(deltaMs),
    0,
    Math.max(0, trackDurationMs - length),
  );
  if (startMs === project.range.startMs) return project;
  return {
    ...project,
    range: { startMs, endMs: startMs + length },
    shots: alignShots(project.shots, startMs),
  };
}

export function trimMixRange(project, edge, deltaMs, trackDurationMs, assets = {}) {
  const { startMs, endMs } = project.range;
  const minimum = Math.min(endMs - startMs, minMixMs);
  const range =
    edge === "start"
      ? {
          startMs: clamp(
            startMs + deltaMs,
            Math.max(0, endMs - MAX_RENDER_MS),
            endMs - minimum,
          ),
          endMs,
        }
      : {
          startMs,
          endMs: clamp(
            endMs + deltaMs,
            startMs + minimum,
            Math.min(trackDurationMs, startMs + MAX_RENDER_MS),
          ),
        };
  return changeRange(project, range, trackDurationMs, assets);
}

export function editCueTiming(project, index, edge, deltaMs) {
  const cue = project.lyrics[index];
  if (!cue || !deltaMs) return project;
  const { startMs: inPoint, endMs: outPoint } = project.range;
  const minimum = Math.min(minShotMs, cue.endMs - cue.startMs);
  let { startMs, endMs, words } = cue;
  const delta = Math.round(deltaMs);
  if (edge === "move") {
    const length = Math.min(outPoint - inPoint, endMs - startMs);
    const nextStart = clamp(startMs + delta, inPoint, outPoint - length);
    const shift = nextStart - startMs;
    words = words
      ?.map((word) => ({
        ...word,
        startMs: Math.max(0, word.startMs + shift),
        endMs: word.endMs + shift,
      }))
      .filter((word) => word.endMs > word.startMs);
    startMs = nextStart;
    endMs = startMs + length;
  } else if (edge === "start") {
    startMs = clamp(
      startMs + delta,
      inPoint,
      Math.min(outPoint, endMs) - minimum,
    );
  } else {
    endMs = clamp(
      endMs + delta,
      Math.max(inPoint, startMs) + minimum,
      outPoint,
    );
  }
  if (startMs === cue.startMs && endMs === cue.endMs) return project;
  return {
    ...project,
    lyrics: project.lyrics.map((line, i) =>
      i === index
        ? { ...cue, startMs, endMs, ...(words ? { words } : {}) }
        : line,
    ),
  };
}

export function moveCut(project, shotId, atMs, assets = {}) {
  const index = project.shots.findIndex((shot) => shot.id === shotId);
  const left = project.shots[index];
  const right = project.shots[index + 1];
  if (!left || !right) return project;
  const footageDuration = (shot) =>
    assets[shot.assetId]?.kind === "video"
      ? (assets[shot.assetId].durationMs ?? Infinity)
      : Infinity;
  const cut = clamp(
    Math.round(atMs),
    Math.min(
      left.endMs,
      Math.max(left.startMs + minShotMs, right.endMs - footageDuration(right)),
    ),
    Math.max(
      left.endMs,
      Math.min(
        right.endMs - minShotMs,
        left.startMs + footageDuration(left) - (left.sourceStartMs ?? 0),
      ),
    ),
  );
  if (cut === left.endMs) return project;
  return {
    ...project,
    shots: project.shots.map((shot, i) => {
      if (i === index) return { ...shot, endMs: cut };
      if (i === index + 1)
        return {
          ...shot,
          startMs: cut,
          sourceStartMs: Math.max(
            0,
            (shot.sourceStartMs ?? 0) + cut - shot.startMs,
          ),
        };
      return shot;
    }),
  };
}

export function moveShot(project, shotId, offset) {
  const shots = [...project.shots];
  const index = shots.findIndex((shot) => shot.id === shotId);
  const other = index + offset;
  if (index < 0 || other < 0 || other >= shots.length || index === other)
    return project;
  const [shot] = shots.splice(index, 1);
  shots.splice(other, 0, shot);
  return { ...project, shots: alignShots(shots, project.range.startMs) };
}

export function removeShot(project, shotId, assets = {}) {
  if (project.shots.length <= 1) return project;
  const i = project.shots.findIndex((shot) => shot.id === shotId);
  if (i < 0) return project;
  const shots = project.shots.filter((shot) => shot.id !== shotId);
  if (i > 0) {
    const prev = shots[i - 1];
    const targetEnd = project.shots[i].endMs;
    const prevAsset = assets[prev.assetId];
    const maxEnd =
      prevAsset?.kind === "video" && Number.isFinite(prevAsset.durationMs)
        ? Math.max(
            prev.endMs,
            prev.startMs +
              Math.floor(prevAsset.durationMs) -
              (prev.sourceStartMs ?? 0),
          )
        : Infinity;
    if (targetEnd - maxEnd >= minShotMs) {
      shots[i - 1] = { ...prev, endMs: maxEnd };
      shots.splice(i, 0, makeFillerShot(project, maxEnd, targetEnd));
    } else {
      shots[i - 1] = { ...prev, endMs: targetEnd };
    }
  } else {
    const next = shots[0];
    const targetStart = project.shots[0].startMs;
    const nextAsset = assets[next.assetId];
    const preRoll = next.sourceStartMs ?? 0;
    const minStart =
      nextAsset?.kind === "video" ? next.startMs - preRoll : -Infinity;
    if (minStart - targetStart >= minShotMs) {
      shots[0] = { ...next, startMs: minStart, sourceStartMs: 0 };
      shots.unshift(makeFillerShot(project, targetStart, minStart));
    } else {
      shots[0] = {
        ...next,
        startMs: targetStart,
        sourceStartMs: Math.max(0, preRoll - (next.startMs - targetStart)),
      };
    }
  }
  return { ...project, shots };
}

export function insertShotAt(project, assetId, name, atMs, asset = null) {
  const { startMs: rangeStart, endMs: rangeEnd } = project.range;
  const pos = clamp(Math.round(atMs), rangeStart, rangeEnd - minShotMs);
  const anchorIndex = project.shots.findIndex(
    (shot) => shot.startMs <= pos && pos < shot.endMs,
  );
  if (anchorIndex < 0 || project.shots.length >= 120) return project;
  const anchor = project.shots[anchorIndex];
  const start =
    pos - anchor.startMs < minShotMs ? anchor.startMs : pos;
  const desired =
    asset?.kind === "video" && Number.isFinite(asset.durationMs)
      ? Math.floor(asset.durationMs)
      : Math.min(4000, anchor.endMs - start);
  let end = Math.min(anchor.endMs, start + Math.max(minShotMs, desired));
  if (anchor.endMs - end > 0 && anchor.endMs - end < minShotMs)
    end = anchor.endMs;
  if (end - start < minShotMs) return project;
  const inserted = {
    id: id(),
    assetId,
    name,
    motion: asset?.kind === "video" ? "still" : "push",
    startMs: start,
    endMs: end,
    sourceStartMs: 0,
  };
  const hasPrefix = anchor.startMs < start;
  const hasSuffix = end < anchor.endMs && project.shots.length + (hasPrefix ? 1 : 0) < 120;
  const effectiveEnd = hasSuffix ? end : anchor.endMs;
  const replacement = [
    ...(hasPrefix ? [{ ...anchor, endMs: start }] : []),
    { ...inserted, endMs: effectiveEnd },
    ...(hasSuffix
      ? [
          {
            ...anchor,
            id: hasPrefix ? id() : anchor.id,
            startMs: effectiveEnd,
            sourceStartMs:
              (anchor.sourceStartMs ?? 0) + (effectiveEnd - anchor.startMs),
          },
        ]
      : []),
  ];
  const shots = [...project.shots];
  shots.splice(anchorIndex, 1, ...replacement);
  return { ...project, shots };
}

export function insertShotAtSeam(project, assetId, name, seamIndex, asset = null) {
  if (project.shots.length >= 120) return project;
  if (seamIndex >= project.shots.length) {
    return appendVisualShot(project, assetId, name, asset);
  }
  const idx = clamp(seamIndex, 0, project.shots.length - 1);
  const audioEnd =
    (project.audio?.projectOriginMs ?? 0) +
    (project.audio?.durationMs ?? project.range.endMs);
  const maxEnd = Math.min(audioEnd, project.range.startMs + MAX_RENDER_MS);
  const available = Math.floor(maxEnd - project.range.endMs);
  const desired =
    asset?.kind === "video" && Number.isFinite(asset.durationMs)
      ? Math.min(4000, Math.floor(asset.durationMs))
      : 3000;

  if (available >= 1000) {
    const len = Math.max(minShotMs, Math.min(available, desired));
    const insertStart = project.shots[idx].startMs;
    const clip = {
      id: id(),
      assetId,
      name,
      motion: asset?.kind === "video" ? "still" : "push",
      startMs: insertStart,
      endMs: insertStart + len,
      sourceStartMs: 0,
    };
    const shiftedTail = project.shots.slice(idx).map((shot) => ({
      ...shot,
      startMs: shot.startMs + len,
      endMs: shot.endMs + len,
    }));
    return {
      ...project,
      range: { ...project.range, endMs: project.range.endMs + len },
      shots: [...project.shots.slice(0, idx), clip, ...shiftedTail],
    };
  }

  const anchor = project.shots[idx];
  const span = anchor.endMs - anchor.startMs;
  if (span >= minShotMs * 2) {
    const len = clamp(
      Math.min(desired, Math.round(span / 2)),
      minShotMs,
      span - minShotMs,
    );
    const clip = {
      id: id(),
      assetId,
      name,
      motion: asset?.kind === "video" ? "still" : "push",
      startMs: anchor.startMs,
      endMs: anchor.startMs + len,
      sourceStartMs: 0,
    };
    const remainder = {
      ...anchor,
      startMs: anchor.startMs + len,
      sourceStartMs: (anchor.sourceStartMs ?? 0) + len,
    };
    const shots = [...project.shots];
    shots.splice(idx, 1, clip, remainder);
    return { ...project, shots };
  }

  if (idx > 0) {
    const prev = project.shots[idx - 1];
    const prevSpan = prev.endMs - prev.startMs;
    if (prevSpan >= minShotMs * 2) {
      const len = clamp(
        Math.min(desired, Math.round(prevSpan / 2)),
        minShotMs,
        prevSpan - minShotMs,
      );
      const cutAt = prev.endMs - len;
      const clip = {
        id: id(),
        assetId,
        name,
        motion: asset?.kind === "video" ? "still" : "push",
        startMs: cutAt,
        endMs: prev.endMs,
        sourceStartMs: 0,
      };
      const shots = [...project.shots];
      shots.splice(idx - 1, 1, { ...prev, endMs: cutAt }, clip);
      return { ...project, shots };
    }
  }
  return project;
}

export function duplicateShot(project, shotId) {
  if (project.shots.length >= 120) return project;
  const idx = project.shots.findIndex((shot) => shot.id === shotId);
  if (idx < 0) return project;
  const shot = project.shots[idx];
  const shotLen = shot.endMs - shot.startMs;
  const audioEnd =
    (project.audio?.projectOriginMs ?? 0) +
    (project.audio?.durationMs ?? project.range.endMs);
  const maxEnd = Math.min(audioEnd, project.range.startMs + MAX_RENDER_MS);
  const available = Math.floor(maxEnd - project.range.endMs);

  if (available >= minShotMs) {
    const len = Math.min(available, shotLen);
    const copy = {
      ...shot,
      id: id(),
      startMs: shot.endMs,
      endMs: shot.endMs + len,
    };
    const shifted = project.shots.slice(idx + 1).map((item) => ({
      ...item,
      startMs: item.startMs + len,
      endMs: item.endMs + len,
    }));
    return {
      ...project,
      range: { ...project.range, endMs: project.range.endMs + len },
      shots: [...project.shots.slice(0, idx + 1), copy, ...shifted],
    };
  }

  if (shotLen < minShotMs * 2) return project;
  const mid = Math.round((shot.startMs + shot.endMs) / 2);
  const first = { ...shot, endMs: mid };
  const second = {
    ...shot,
    id: id(),
    startMs: mid,
    endMs: shot.endMs,
  };
  const shots = [...project.shots];
  shots.splice(idx, 1, first, second);
  return { ...project, shots };
}

export function appendVisualShot(project, assetId, name, asset = null) {
  if (project.shots.length >= 120) return project;
  const audioEnd =
    (project.audio?.projectOriginMs ?? 0) +
    (project.audio?.durationMs ?? project.range.endMs);
  const maxEnd = Math.min(audioEnd, project.range.startMs + MAX_RENDER_MS);
  const available = Math.floor(maxEnd - project.range.endMs);
  if (available >= minShotMs) {
    const desired =
      asset?.kind === "video" && Number.isFinite(asset.durationMs)
        ? Math.min(available, Math.floor(asset.durationMs))
        : Math.min(available, 4000);
    if (desired >= minShotMs) {
      const clip = {
        id: id(),
        assetId,
        name,
        motion: asset?.kind === "video" ? "still" : "push",
        startMs: project.range.endMs,
        endMs: project.range.endMs + desired,
        sourceStartMs: 0,
      };
      return {
        ...project,
        range: { ...project.range, endMs: clip.endMs },
        shots: [...project.shots, clip],
      };
    }
  }
  const next = addShot(project, assetId, name);
  if (next === project || asset?.kind !== "video") return next;
  const shots = [...next.shots];
  shots[shots.length - 1] = { ...shots.at(-1), motion: "still" };
  return { ...next, shots };
}

export function addShot(project, assetId, name) {
  const shot = project.shots.at(-1);
  const at = Math.round((shot.startMs + shot.endMs) / 2);
  const split = splitShot(project, shot.id, at);
  if (split.shots.length === project.shots.length) return project;
  const next = split.shots.at(-1);
  return {
    ...split,
    shots: [
      ...split.shots.slice(0, -1),
      { ...next, assetId, name, sourceStartMs: 0 },
    ],
  };
}

export function createGeneratedProject({ title, track, artwork }) {
  if (!artwork?.id || !["image", "video"].includes(artwork.kind)) {
    throw new Error("Generate an opening visual before starting the edit.");
  }
  const isVideo = artwork.kind === "video";
  const range = { ...track.range };
  if (isVideo) {
    const durationMs = Math.min(
      artwork.durationMs,
      track.durationMs - range.startMs,
      12000,
    );
    if (
      !Number.isSafeInteger(artwork.durationMs) ||
      !Number.isSafeInteger(durationMs) ||
      durationMs < 1000
    ) {
      throw new Error("Choose at least one second of playable opening video.");
    }
    range.endMs = range.startMs + durationMs;
  }
  const project = createProject(track, "cinematic");
  return {
    ...project,
    title: title.trim().slice(0, 65) || track.title,
    range,
    ...(hasWordTimedLyrics(project.lyrics)
      ? { look: { ...project.look, lyrics: "karaoke" } }
      : {}),
    shots: [
      {
        id: id(),
        assetId: artwork.id,
        name: artwork.name,
        startMs: range.startMs,
        endMs: range.endMs,
        sourceStartMs: 0,
        motion: isVideo ? "still" : "push",
      },
    ],
  };
}
