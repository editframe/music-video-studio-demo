import { lyricLayerId, readLayer } from "./layers.mjs";

export const projectSelection = { kind: "project" };

export function activeScene(project, timeMs) {
  const at = project.range.startMs + timeMs;
  return (
    project.shots.find((scene) => at < scene.endMs) ?? project.shots.at(-1)
  );
}

export function readSelection(project, selection) {
  const { kind, id } = selection;
  const { startMs, endMs } = project.range;
  if (kind === "scene") {
    const shot = project.shots.find((scene) => scene.id === id);
    if (shot)
      return {
        ...selection,
        name: shot.name,
        startMs: shot.startMs - startMs,
        endMs: shot.endMs - startMs,
        object: shot,
      };
  } else if (kind === "lyric") {
    const cueIndex = project.lyrics.findIndex(
      (cue, index) => lyricLayerId(cue, index) === id,
    );
    if (cueIndex >= 0) {
      const cue = project.lyrics[cueIndex];
      return {
        ...selection,
        name: cue.text,
        startMs: cue.startMs - startMs,
        endMs: cue.endMs - startMs,
        cueIndex,
        object: cue,
      };
    }
  } else if (kind === "overlay") {
    const layer = readLayer(project, id);
    if (layer)
      return {
        ...selection,
        name: id === "title" ? "Title" : "Waveform",
        startMs: layer.startMs,
        endMs: layer.endMs,
        object: layer,
      };
  } else if (kind === "master") {
    return { kind, name: "Master audio", startMs: 0, endMs: endMs - startMs };
  }
  return {
    ...projectSelection,
    name: project.title,
    startMs: 0,
    endMs: endMs - startMs,
  };
}

export function selectionLabel(selection) {
  if (selection.kind === "scene") return `Scene · ${selection.name}`;
  if (selection.kind === "lyric") return `Lyric · ${selection.name}`;
  if (selection.kind === "project") return "Whole project";
  return selection.name;
}
