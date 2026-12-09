import { MAX_RENDER_MS } from "./composition.mjs";

const minimumSceneMs = 250;
const maximumScenes = 120;

function sceneBaseline(shot) {
  const { assetId, sourceStartMs = 0, startMs, endMs } = shot;
  return { assetId, sourceStartMs, startMs, endMs };
}

function timelineFingerprint(project, anchor, startMs, endMs) {
  return {
    projectId: project.id,
    rangeStartMs: project.range.startMs,
    rangeEndMs: project.range.endMs,
    startMs,
    endMs,
    anchorId: anchor?.id ?? null,
    anchorAssetId: anchor?.assetId ?? null,
    anchorStartMs: anchor?.startMs ?? null,
    anchorEndMs: anchor?.endMs ?? null,
    anchorSourceStartMs: anchor ? (anchor.sourceStartMs ?? 0) : null,
  };
}

function timelineSlot(project, atMs) {
  const { startMs: rangeStartMs, endMs: rangeEndMs } = project.range;
  if (!Number.isFinite(atMs) || atMs < rangeStartMs || atMs >= rangeEndMs)
    return null;
  const position = Math.round(atMs);
  const anchor = project.shots.find(
    (shot) => shot.startMs <= position && position < shot.endMs,
  );
  const nextStart = project.shots.reduce(
    (end, shot) =>
      shot.startMs > position ? Math.min(end, shot.startMs) : end,
    rangeEndMs,
  );
  const endMs = Math.min(rangeEndMs, anchor?.endMs ?? nextStart);
  let startMs = position;
  if (anchor && position - anchor.startMs < minimumSceneMs)
    startMs = Math.max(rangeStartMs, anchor.startMs);
  if (endMs - startMs < minimumSceneMs) return null;
  return {
    anchor,
    startMs,
    endMs,
    fingerprint: timelineFingerprint(project, anchor, startMs, endMs),
  };
}

export function timelineAppendCapacity(project) {
  const { range, audio, shots } = project;
  const masterEnd = (audio.projectOriginMs ?? 0) + audio.durationMs;
  const renderEnd = range.startMs + MAX_RENDER_MS;
  const available = Math.floor(Math.min(masterEnd, renderEnd) - range.endMs);
  return shots.length < maximumScenes && available >= minimumSceneMs
    ? available
    : 0;
}

function timelineAppendSlot(project) {
  const available = timelineAppendCapacity(project);
  if (!available) return null;
  const startMs = project.range.endMs;
  const endMs = startMs + available;
  const last = project.shots.at(-1);
  return {
    startMs,
    endMs,
    fingerprint: {
      ...timelineFingerprint(project, last, startMs, endMs),
      audioAssetId: project.audio.assetId,
      audioOriginMs: project.audio.projectOriginMs ?? 0,
      audioDurationMs: project.audio.durationMs,
    },
  };
}

export function timelineTakeSceneId(job) {
  return job.id ? `timeline-take-${job.id}` : null;
}

export function captureTakeTarget(project, target) {
  if (target.kind === "timeline") {
    const append = target.placement === "append";
    const slot = append
      ? timelineAppendSlot(project)
      : timelineSlot(project, target.startMs);
    if (!slot)
      throw new Error(
        append
          ? "There is no room after the last clip. Choose a position at the playhead."
          : "Move the playhead to a spot with room for a new clip.",
      );
    return {
      target: { ...target, startMs: slot.startMs, endMs: slot.endMs },
      baseline: slot.fingerprint,
    };
  }
  if (target.kind === "master") {
    return {
      target,
      baseline: { assetId: project.audio.assetId, ...project.range },
    };
  }
  const shot = project.shots.find((scene) => scene.id === target.id);
  return shot && target.kind === "scene"
    ? { target, baseline: sceneBaseline(shot) }
    : {};
}

export function resolveTakeTarget(project, job) {
  const { target, baseline } = job;
  if (!target || !baseline) throw new Error("This take is available in Media.");
  if (target.kind === "timeline") {
    const id = timelineTakeSceneId(job);
    const placed = project.shots.find((shot) => shot.id === id);
    if (placed) return placed;
    const slot =
      target.placement === "append"
        ? timelineAppendSlot(project)
        : timelineSlot(project, target.startMs);
    if (
      !slot ||
      Object.entries(slot.fingerprint).some(
        ([key, value]) => baseline[key] !== value,
      )
    ) {
      throw new Error(
        "The timeline position changed. This clip is still available in Media.",
      );
    }
    return {
      id,
      startMs: slot.startMs,
      endMs: slot.endMs,
      anchor: slot.anchor,
    };
  }
  if (target.kind === "master") {
    const current = captureTakeTarget(project, target).baseline;
    if (Object.keys(current).some((key) => current[key] !== baseline[key])) {
      throw new Error(
        "The master excerpt changed. This score is still available in Media.",
      );
    }
    return current;
  }
  const shot = project.shots.find((scene) => scene.id === target.id);
  if (!shot)
    throw new Error(
      "The original scene was removed. This take is still available in Media.",
    );
  const current = sceneBaseline(shot);
  if (Object.keys(current).some((key) => current[key] !== baseline[key])) {
    throw new Error(
      "The original scene changed. This take is still available in Media.",
    );
  }
  return shot;
}

function addTimelineTake(project, job, asset) {
  const { id, startMs, endMs, anchor } = resolveTakeTarget(project, job);
  if (!id) throw new Error("Wait for the generated clip to finish.");
  const placed = project.shots.find((shot) => shot.id === id);
  if (placed) {
    if (placed.assetId === asset.id) return project;
    throw new Error(
      "The timeline position changed. This clip is still available in Media.",
    );
  }
  if (asset.kind !== "video" || !Number.isFinite(asset.durationMs))
    throw new Error("This generated clip does not have readable video.");

  let clipEnd = Math.min(endMs, startMs + Math.floor(asset.durationMs));
  // Keep a usable remainder of the previous shot when the take ends just before a cut.
  if (anchor && clipEnd < endMs && endMs - clipEnd < minimumSceneMs)
    clipEnd = endMs - minimumSceneMs;
  if (clipEnd - startMs < minimumSceneMs)
    throw new Error(
      "This clip is too short for the timeline position. It is still available in Media.",
    );

  const clip = {
    id,
    assetId: asset.id,
    name: asset.name,
    motion: "still",
    startMs,
    endMs: clipEnd,
    sourceStartMs: 0,
  };
  if (job.target.placement === "append") {
    return {
      ...project,
      range: { ...project.range, endMs: clipEnd },
      shots: [...project.shots, clip],
    };
  }
  const hasPrefix = anchor && anchor.startMs < startMs;
  const hasSuffix = anchor && clipEnd < anchor.endMs;
  const insertAt = anchor
    ? project.shots.indexOf(anchor)
    : project.shots.findIndex((shot) => shot.startMs > startMs);
  const shots = [...project.shots];
  shots.splice(
    insertAt < 0 ? shots.length : insertAt,
    anchor ? 1 : 0,
    ...(hasPrefix ? [{ ...anchor, endMs: startMs }] : []),
    clip,
    ...(hasSuffix
      ? [
          {
            ...anchor,
            id: hasPrefix ? `${id}-tail` : anchor.id,
            startMs: clipEnd,
            sourceStartMs:
              (anchor.sourceStartMs ?? 0) + clipEnd - anchor.startMs,
          },
        ]
      : []),
  );
  if (shots.length > maximumScenes)
    throw new Error(
      "The timeline already has the maximum number of scenes. This clip is still available in Media.",
    );
  return { ...project, shots };
}

export function useVisualTake(project, job, asset) {
  if (job.target?.kind === "timeline")
    return addTimelineTake(project, job, asset);
  const shot = resolveTakeTarget(project, job);
  if (
    asset.kind === "video" &&
    asset.durationMs + 34 < shot.endMs - shot.startMs
  ) {
    throw new Error(
      "This take is too short for the slot. Shorten the scene or generate a longer take.",
    );
  }
  return {
    ...project,
    shots: project.shots.map((scene) =>
      scene === shot
        ? { ...scene, assetId: asset.id, name: asset.name, sourceStartMs: 0 }
        : scene,
    ),
  };
}
