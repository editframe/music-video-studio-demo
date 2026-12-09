import { lyricLayerId } from "./layers.mjs";

const roomPattern = /^[a-f0-9]{32}$/;
const projectSlugPattern = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/;

const TAB_ALIASES = {
  inspector: "properties",
  properties: "properties",
  style: "properties",
  captions: "layers",
  overlays: "layers",
  layers: "layers",
  ai: "assistant",
  assistant: "assistant",
};

const MODE_ALIASES = {
  chat: "edit",
  edit: "edit",
  video: "video",
  artwork: "artwork",
  music: "music",
};

const BIN_ALIASES = {
  clips: "visuals",
  visuals: "visuals",
  music: "tracks",
  tracks: "tracks",
};

const DIALOGS = new Set(["export", "share", "jobs"]);

export function parseStudioRoute(rawUrl, baseOrigin = "http://localhost") {
  let url;
  try {
    url = rawUrl instanceof URL ? rawUrl : new URL(String(rawUrl), baseOrigin);
  } catch {
    return { explicitView: null };
  }
  const path = url.pathname.replace(/\/+$/, "") || "/";
  let explicitView = null;
  let createMode = null;
  let projectId = null;

  if (path === "/library") {
    explicitView = "library";
  } else if (path === "/create") {
    explicitView = "create";
    createMode = "library";
  } else if (path === "/create/scratch") {
    explicitView = "create";
    createMode = "scratch";
  } else if (path === "/studio") {
    explicitView = "studio";
  } else {
    const studioMatch = /^\/(?:studio|projects)\/([a-zA-Z0-9][a-zA-Z0-9_-]{0,79})$/.exec(
      path,
    );
    if (studioMatch) {
      explicitView = "studio";
      projectId = studioMatch[1];
    }
  }

  const queryProject = url.searchParams.get("project");
  if (!projectId && queryProject && projectSlugPattern.test(queryProject)) {
    projectId = queryProject;
    explicitView ??= "studio";
  }

  const queryView = url.searchParams.get("view");
  if (!explicitView && ["create", "studio", "library"].includes(queryView)) {
    explicitView = queryView;
  }

  const rawRoom = url.searchParams.get("room");
  const roomId = rawRoom && roomPattern.test(rawRoom) ? rawRoom : null;
  if (roomId) explicitView = "studio";

  let timeMs = null;
  const rawTime = url.searchParams.get("t");
  if (rawTime !== null && rawTime !== "") {
    const parsedSeconds = Number(rawTime);
    if (Number.isFinite(parsedSeconds) && parsedSeconds >= 0) {
      timeMs = Math.round(Math.min(240, parsedSeconds) * 1000);
      explicitView ??= "studio";
    }
  }

  let select = null;
  const rawSelect = url.searchParams.get("select");
  if (rawSelect) {
    if (rawSelect === "project" || rawSelect === "master") {
      select = { kind: rawSelect };
    } else if (rawSelect === "title" || rawSelect === "waveform") {
      select = { kind: "overlay", id: rawSelect };
    } else if (rawSelect.startsWith("scene:")) {
      const ref = rawSelect.slice("scene:".length);
      if (ref) select = { kind: "scene", ref };
    } else if (rawSelect.startsWith("lyric:")) {
      const ref = rawSelect.slice("lyric:".length);
      if (ref) select = { kind: "lyric", ref };
    }
    if (select) explicitView ??= "studio";
  }

  const rawTab = url.searchParams.get("tab");
  const inspectorTab = rawTab && TAB_ALIASES[rawTab] ? TAB_ALIASES[rawTab] : null;
  if (inspectorTab) explicitView ??= "studio";

  const rawMode = url.searchParams.get("mode");
  const assistantMode =
    rawMode && MODE_ALIASES[rawMode] ? MODE_ALIASES[rawMode] : null;
  if (assistantMode) explicitView ??= "studio";

  const rawBin = url.searchParams.get("bin");
  const mediaTab = rawBin && BIN_ALIASES[rawBin] ? BIN_ALIASES[rawBin] : null;

  const rawDialog = url.searchParams.get("dialog");
  const dialog = rawDialog && DIALOGS.has(rawDialog) ? rawDialog : null;

  return {
    explicitView,
    createMode,
    projectId,
    roomId,
    timeMs,
    select,
    inspectorTab,
    assistantMode,
    mediaTab,
    dialog,
  };
}

export function resolveRouteSelection(project, parsedSelect) {
  if (!parsedSelect || !project) return null;
  if (parsedSelect.kind === "project") return { kind: "project" };
  if (parsedSelect.kind === "master") return { kind: "master" };
  if (parsedSelect.kind === "overlay")
    return { kind: "overlay", id: parsedSelect.id };
  if (parsedSelect.kind === "scene") {
    const { ref } = parsedSelect;
    const direct = project.shots?.find((shot) => shot.id === ref);
    if (direct) return { kind: "scene", id: direct.id };
    if (/^\d+$/.test(ref)) {
      const idx = Number(ref) - 1;
      const byIndex = project.shots?.[idx];
      if (byIndex) return { kind: "scene", id: byIndex.id };
    }
    return null;
  }
  if (parsedSelect.kind === "lyric") {
    const { ref } = parsedSelect;
    const lyrics = project.lyrics ?? [];
    const directIdx = lyrics.findIndex(
      (cue, i) => cue.id === ref || lyricLayerId(cue, i) === `lyric:${ref}`,
    );
    if (directIdx >= 0) {
      return {
        kind: "lyric",
        id: lyricLayerId(lyrics[directIdx], directIdx),
      };
    }
    if (/^\d+$/.test(ref)) {
      const idx = Number(ref) - 1;
      if (lyrics[idx]) {
        return { kind: "lyric", id: lyricLayerId(lyrics[idx], idx) };
      }
    }
    return null;
  }
  return null;
}

export function serializeSelectionParam(project, selection) {
  if (!selection || selection.kind === "project") return null;
  if (selection.kind === "master") return "master";
  if (selection.kind === "overlay" && selection.id) return selection.id;
  if (selection.kind === "scene" && project?.shots) {
    const index = project.shots.findIndex((shot) => shot.id === selection.id);
    if (index >= 0) return `scene:${index + 1}`;
  }
  if (selection.kind === "lyric" && project?.lyrics) {
    const index = project.lyrics.findIndex(
      (cue, i) => lyricLayerId(cue, i) === selection.id,
    );
    if (index >= 0) return `lyric:${index + 1}`;
  }
  return null;
}

export function formatStudioUrl(
  {
    view = "studio",
    createMode = "library",
    project = null,
    roomId = null,
    guest = false,
    timeMs = 0,
    selection = null,
    inspectorTab = "properties",
    assistantMode = "edit",
    mediaTab = "visuals",
    dialog = null,
  },
  origin = "http://localhost",
) {
  const url = new URL("/", origin);
  if (guest) {
    url.pathname = "/";
    if (roomId) url.searchParams.set("room", roomId);
    if (Number.isFinite(timeMs) && timeMs >= 50) {
      url.searchParams.set("t", Number((timeMs / 1000).toFixed(2)).toString());
    }
    const sel = serializeSelectionParam(project, selection);
    if (sel) url.searchParams.set("select", sel);
    return url.pathname + url.search;
  }

  if (view === "library") {
    url.pathname = "/library";
    if (dialog && DIALOGS.has(dialog)) url.searchParams.set("dialog", dialog);
    return url.pathname + url.search;
  }

  if (view === "create") {
    url.pathname = createMode === "scratch" ? "/create/scratch" : "/create";
    if (dialog && DIALOGS.has(dialog)) url.searchParams.set("dialog", dialog);
    return url.pathname + url.search;
  }

  const slug =
    project?.id && projectSlugPattern.test(project.id) ? project.id : null;
  url.pathname = slug ? `/studio/${slug}` : "/studio";

  if (roomId && roomPattern.test(roomId)) {
    url.searchParams.set("room", roomId);
  }
  if (Number.isFinite(timeMs) && timeMs >= 50) {
    url.searchParams.set("t", Number((timeMs / 1000).toFixed(2)).toString());
  }
  const sel = serializeSelectionParam(project, selection);
  if (sel) url.searchParams.set("select", sel);

  if (inspectorTab === "layers") {
    url.searchParams.set("tab", "captions");
  } else if (inspectorTab === "assistant") {
    url.searchParams.set("tab", "ai");
    const modeLabel = assistantMode === "edit" ? "chat" : assistantMode;
    if (modeLabel) url.searchParams.set("mode", modeLabel);
  }

  if (mediaTab === "tracks") {
    url.searchParams.set("bin", "music");
  }
  if (dialog && DIALOGS.has(dialog)) {
    url.searchParams.set("dialog", dialog);
  }
  return url.pathname + url.search;
}
