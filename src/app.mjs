import { createIcons, icons } from "lucide";
import "./studio.css";
import { createModes, scratchScreen } from "./scratch-view.mjs";
import { mountPreview, renderStudioVideo } from "./preview.mjs";
import { readVideoDuration, readVideoThumbnails } from "./video-media.mjs";
import { tracks as bundledTracks } from "./tracks.mjs";
import {
  greenhouseAssets,
  greenhouseProject,
  greenhouseTrack,
} from "./greenhouse.mjs";
import { assetPicker, assistantPanel, sharePanel } from "./advanced-view.mjs";
import {
  applyScopedAssistantEdits,
  previewAssistantEdits,
} from "./assistant-edits.mjs";
import {
  layerBox,
  lyricLayerId,
  readLayer,
  updateLayer,
  visibleLayersAt,
} from "./layers.mjs";
import {
  activeScene,
  projectSelection,
  readSelection,
  selectionLabel,
} from "./selection.mjs";
import {
  captureTakeTarget,
  resolveTakeTarget,
  timelineAppendCapacity,
  timelineTakeSceneId,
  useVisualTake,
} from "./generation-takes.mjs";
import { transcriptCues, updateCueWords } from "./transcription.mjs";
import { connectRoom, createRoom } from "./collaboration.mjs";
import {
  formatStudioUrl,
  parseStudioRoute,
  resolveRouteSelection,
} from "./router.mjs";
import {
  addShot,
  appendVisualShot,
  applyTreatment,
  art,
  changeRange,
  clamp,
  createProject,
  createGeneratedProject,
  duplicateShot,
  editCueTiming,
  formats,
  insertShotAt,
  insertShotAtSeam,
  moveCut,
  moveShot,
  removeShot,
  slideMixRange,
  splitShot,
  trimMixRange,
  useMasterTrack,
} from "./studio.mjs";
import {
  createScreen,
  cueIndices,
  editorShell,
  escape,
  formatTime,
  header,
  icon,
  iconButton,
  inspector,
  libraryScreen,
  mediaPanel,
  projectBar,
  timeline,
} from "./view.mjs";

const app = document.querySelector("#app");
const sessionAccess = await fetch("/api/session", { cache: "no-store" })
  .then((response) => (response.ok ? response.json() : null))
  .catch(() => null);
if (
  !sessionAccess ||
  !["account", "viewer", "editor"].includes(sessionAccess.access)
) {
  app.innerHTML = `<main class="common shared-state"><h1>Studio could not open</h1><p>Reopen the link to try again.</p></main>`;
  throw new Error("Studio access could not be verified.");
}
const guest = sessionAccess.access !== "account";
const readOnly = sessionAccess.access === "viewer";
const guestSharing = Boolean(sessionAccess.guestSharing) && !guest;
const access = { guest, readOnly };
const storageKey = guest
  ? `music-video-studio:guest:${sessionAccess.roomId}`
  : "music-video-studio:session-1";
const readStorage = () => {
  try {
    return JSON.parse(localStorage.getItem(storageKey)) ?? {};
  } catch {
    return {};
  }
};
const saved = readStorage();
const demoTracks = [...bundledTracks, greenhouseTrack];
const tracks = [...demoTracks, ...(saved.tracks ?? [])];
const assets = {
  ...art,
  ...greenhouseAssets,
  ...Object.fromEntries(
    demoTracks.map((track) => [
      track.audioAssetId,
      { src: "/media/" + track.audioAssetId, name: track.title, kind: "audio" },
    ]),
  ),
  ...saved.assets,
};
const projects = (
  saved.projects?.length
    ? saved.projects
    : [structuredClone(greenhouseProject), createProject(tracks[0])]
).map((item) =>
  item.lyrics.some((cue) => !cue.id)
    ? {
        ...item,
        lyrics: item.lyrics.map((cue, index) =>
          cue.id ? cue : { ...cue, id: `cue-${index}` },
        ),
      }
    : item,
);
if (!projects.some((item) => item.id === greenhouseProject.id))
  projects.unshift(structuredClone(greenhouseProject));

const initialRoute = parseStudioRoute(location.href);
let project =
  (initialRoute.projectId &&
    projects.find((p) => p.id === initialRoute.projectId)) ||
  projects.find((p) => p.id === saved.activeProject) ||
  projects[0];
let view = guest
  ? "studio"
  : (initialRoute.explicitView ??
    (["create", "studio", "library"].includes(saved.view)
      ? saved.view
      : "studio"));
let mediaTab = initialRoute.mediaTab ?? "visuals";
let inspectorTab =
  initialRoute.inspectorTab === "style"
    ? "properties"
    : (initialRoute.inspectorTab ?? "properties");
let selection =
  resolveRouteSelection(project, initialRoute.select) ?? projectSelection;
let audition = null;
let timeMs =
  initialRoute.timeMs != null
    ? clamp(initialRoute.timeMs, 0, project.range.endMs - project.range.startMs)
    : 0;
let suppressRouteSync = false;
let preview;
let startingPreview;
let previewPlaying = false;
let loop = false;
let previewMuted = false;
let mixBarOpen = saved.mixBarOpen ?? true;
let overlaysOpen = null;
let confirmRevokeRole = null;
let pendingButtonPress = null;
let cloudEnabled = false;
let drag = null;
let timelineZoom = 1;
let suppressTimelineClick = false;
let assetUse = "replace";
let toastTimer;
let cloudTimer;
let localBusy = false;
let exportMode = "local";
let exportFormat = project.format;
const draft = {
  trackId: project.trackId,
  direction: "",
  template: project.look.template,
};
let createMode = initialRoute.createMode ?? "library";
const scratch = {
  title: "",
  musicPrompt: "",
  artworkPrompt: "",
  videoPrompt: "",
  visualMode: "video",
  pending: null,
  track: null,
  artwork: null,
  error: null,
};
const history = { past: [], future: [] };
const jobs = saved.jobs ?? [];
const batchFormats = new Set();
let acceptingBatch = false;

const assistantConfig = {
  source: "service",
  artworkEnabled: false,
  musicEnabled: false,
  videoEnabled: false,
  transcriptionEnabled: false,
};
const transcriptionDrafts = new Map();
const conversations = new Map(Object.entries(saved.conversations ?? {}));
function assistantFor(id = project.id) {
  if (!conversations.has(id)) {
    conversations.set(id, {
      messages: [],
      drafts: {},
      mode: "edit",
      proposal: null,
    });
  }
  return conversations.get(id);
}
if (initialRoute.assistantMode) {
  assistantFor(project.id).mode = initialRoute.assistantMode;
}
const generationJobs = new Map();
const generationSubmissions = new Map(
  Object.entries(saved.generationSubmissions ?? {}).map(([key, request]) => [
    key,
    { ...request, submitting: false },
  ]),
);
const localGenerationKey = saved.localGenerationKey ?? crypto.randomUUID();
let generationTimer;
let generationSync = 0;
const picker = {
  kind: "visual",
  destination: "replace",
  search: "",
  uploading: false,
};
let dropTarget;
let activeSceneDrop = null;
let draggedAssetKind = null;
let draggingMedia = false;
let canvasDrag;
let suppressCanvasClick = false;
const dragType = "application/x-editframe-asset";
const videoThumbnails = new Map();
const thumbnailReads = new Map();

const roomMap = saved.roomMap ?? {};
const initialRoom = guest
  ? sessionAccess.roomId
  : initialRoute.roomId;
let roomId = null;
let room = null;
let roomEpoch = 0;
let roomStatus = "local";
let roomPeople = [];
let roomPending = false;
let roomAssets = new Set();
let guestAssets = new Set();
let guestReady = false;
let guestError = "";
let links = null;
let linksPending = false;
let linksError = "";
let localName = saved.localName ?? "";
let workspaceTheme = saved.workspaceTheme === "teal" ? "teal" : "violet";
document.documentElement.dataset.workspaceTheme = workspaceTheme;
let pendingRemoteDraw = false;
let watchState = null;
let watchDetached = false;
let watchAudio = false;
let watchApplying = 0;
let watchPending = false;
let queuedWatchSeek;

const currentTrack = () =>
  tracks.find((track) => track.id === project.trackId) ?? tracks[0];
const visibleTracks = () => (guest ? [currentTrack()] : tracks);
const duration = () => project.range.endMs - project.range.startMs;
const selected = () => readSelection(project, selection);
const selectedShotId = () =>
  selection.kind === "scene" ? selection.id : activeScene(project, timeMs).id;
const selectedCueIndex = () => selected().cueIndex ?? null;

function activeDialogName() {
  const exp = document.querySelector("#export-dialog");
  if (exp?.open) return exp.dataset.jobsOnly === "true" ? "jobs" : "export";
  if (document.querySelector("#share-dialog")?.open) return "share";
  return null;
}

function syncUrl({ push = false } = {}) {
  if (suppressRouteSync) return;
  const nextHref = formatStudioUrl(
    {
      view,
      createMode,
      project,
      roomId,
      guest,
      timeMs,
      selection,
      inspectorTab,
      assistantMode: assistantFor().mode,
      mediaTab,
      dialog: activeDialogName(),
    },
    location.origin,
  );
  const currentHref = location.pathname + location.search;
  if (nextHref === currentHref) return;
  window.history[push ? "pushState" : "replaceState"](null, "", nextHref);
}

function selectObject(kind, id, { locate = false, properties = false } = {}) {
  const target = readSelection(project, { kind, id });
  selection = { kind: target.kind, id: target.id };
  if (properties || inspectorTab !== "assistant") inspectorTab = "properties";
  if (
    locate &&
    target.kind !== "project" &&
    target.kind !== "master" &&
    (timeMs < target.startMs || timeMs >= target.endMs)
  ) {
    seek(Math.max(0, target.startMs));
  }
  drawPanels();
  const placeholder = document.querySelector("#preview-placeholder");
  if (placeholder && !placeholder.hidden)
    setPreviewPoster(placeholder, audition?.project ?? project, timeMs);
  drawCanvasSelection();
  scheduleThumbnails();
  syncUrl();
}
const trackCover = (track) =>
  track.id === greenhouseTrack.id
    ? "/media/greenhouse-cover.jpg"
    : track.id === "glass-tides"
      ? art["glass-tides.jpg"].src
      : art["night-platform.jpg"].src;
const cover = (p = project) => {
  const a = assets[p.shots?.[0]?.assetId];
  return a?.kind === "image"
    ? a.src
    : trackCover(tracks.find((t) => t.id === p.trackId) ?? tracks[0]);
};
const decorate = () => createIcons({ icons, attrs: { "stroke-width": 1.7 } });

function thumbnailSources(id) {
  const asset = assets[id];
  if (asset?.kind !== "video") return {};
  const generated = videoThumbnails.get(id);
  const cached = generated?.source === asset.src ? generated : null;
  const fixture =
    greenhouseAssets[id]?.src === asset.src ? greenhouseAssets[id] : null;
  return {
    posterSrc: cached?.posterSrc ?? asset.posterSrc ?? fixture?.posterSrc,
    filmstripSrc:
      cached?.filmstripSrc ?? asset.filmstripSrc ?? fixture?.filmstripSrc,
  };
}

const visibleAssets = () =>
  Object.fromEntries(
    Object.entries(assets)
      .filter(([id]) => !guest || guestAssets.has(id))
      .map(([id, asset]) => [
        id,
        asset.kind === "video" ? { ...asset, ...thumbnailSources(id) } : asset,
      ]),
  );

function scheduleThumbnails() {
  for (const [id, operation] of thumbnailReads) {
    if (assets[id]?.src !== operation.source) operation.controller.abort();
  }
  const selectedAsset = project.shots.find(
    (shot) => shot.id === selection.id,
  )?.assetId;
  const priority = new Set([
    selectedAsset,
    ...project.shots.map((shot) => shot.assetId),
    ...(guest ? guestAssets : Object.keys(assets)),
  ]);
  for (const id of priority) {
    if (thumbnailReads.size >= 2) break;
    const asset = assets[id];
    if (
      asset?.kind !== "video" ||
      thumbnailReads.has(id) ||
      videoThumbnails.get(id)?.source === asset.src
    )
      continue;
    const initial = thumbnailSources(id);
    if (initial.posterSrc && initial.filmstripSrc) continue;
    const entry = { source: asset.src, ...initial };
    const operation = { source: asset.src, controller: new AbortController() };
    videoThumbnails.set(id, entry);
    thumbnailReads.set(id, operation);
    const publish = (update) => {
      if (
        assets[id]?.src !== operation.source ||
        thumbnailReads.get(id) !== operation
      )
        return;
      Object.assign(entry, update);
      updateThumbnailNodes(id, entry);
    };
    void readVideoThumbnails(asset.src, {
      signal: operation.controller.signal,
      onPoster: (posterSrc) => publish({ posterSrc }),
    })
      .then((thumbnails) => {
        if (thumbnails) publish(thumbnails);
      })
      .catch(() => {
        // Keep the first frame if a later seek fails.
      })
      .finally(() => {
        thumbnailReads.delete(id);
        scheduleThumbnails();
      });
  }
}

function updateThumbnailNodes(id, { posterSrc, filmstripSrc }) {
  const selector = CSS.escape(id);
  for (const scene of app.querySelectorAll(
    `[data-scene-asset="${selector}"]`,
  )) {
    scene.style.setProperty(
      "--scene-thumbnail",
      `url(${JSON.stringify(filmstripSrc || posterSrc)})`,
    );
    scene.style.backgroundSize = filmstripSrc ? "100% 100%" : "";
    scene.querySelector("[data-video-placeholder]")?.remove();
  }
  if (!posterSrc) return;
  for (const placeholder of app.querySelectorAll(
    `[data-visual="${selector}"] [data-video-placeholder], [data-picker-asset="${selector}"] [data-video-placeholder]`,
  )) {
    const poster = document.createElement("img");
    poster.alt = "";
    poster.src = posterSrc;
    placeholder.replaceWith(poster);
  }
  for (const poster of app.querySelectorAll(
    `[data-inspector-poster][data-asset-id="${selector}"], [data-generation-poster][data-asset-id="${selector}"]`,
  )) {
    if (poster.tagName === "VIDEO") {
      poster.poster = posterSrc;
      continue;
    }
    poster.src = posterSrc;
    poster.hidden = false;
    const placeholder = poster.parentElement?.querySelector(
      "[data-inspector-poster-placeholder], [data-generation-poster-placeholder]",
    );
    if (placeholder) placeholder.hidden = true;
  }
  const previewPoster = app.querySelector(
    `#preview-placeholder[data-asset-id="${selector}"]:not([hidden])`,
  );
  if (previewPoster) previewPoster.src = posterSrc;
}

function persist() {
  if (guest) {
    try {
      localStorage.setItem(
        storageKey,
        JSON.stringify({ localName, workspaceTheme, mixBarOpen }),
      );
    } catch {
      /* Preferences stay in memory. */
    }
    return;
  }
  const customAssets = Object.fromEntries(
    Object.entries(assets).filter(([, a]) => a.src.startsWith("/api/assets/")),
  );
  const session = {
    projects,
    activeProject: project.id,
    view,
    tracks: tracks.filter(
      (track) => !demoTracks.some((t) => t.id === track.id),
    ),
    assets: customAssets,
    jobs: jobs.filter((job) => job.mode === "cloud"),
    conversations: Object.fromEntries(
      [...conversations].map(([id, { pending, ...conversation }]) => [
        id,
        conversation,
      ]),
    ),
    generationSubmissions: Object.fromEntries(generationSubmissions),
    localGenerationKey,
    roomMap,
    localName,
    workspaceTheme,
    mixBarOpen,
  };
  try {
    localStorage.setItem(storageKey, JSON.stringify(session));
  } catch {
    /* Editing continues in memory. */
  }
}

function toast(message) {
  let notification = document.querySelector("#toast");
  if (!notification) {
    notification = document.createElement("p");
    notification.id = "toast";
    notification.className = "toast";
    notification.setAttribute("role", "status");
    notification.setAttribute("popover", "manual");
    document.body.append(notification);
  }
  notification.textContent = message;
  notification.hidden = false;
  try {
    notification.showPopover?.();
  } catch {
    /* Popover already open or unsupported. */
  }
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    try {
      notification.hidePopover?.();
    } catch {
      /* Ignore when already closed. */
    }
    notification.hidden = true;
  }, 4200);
}

function chooseProject(next, { pushRoute = true } = {}) {
  if (!next || guest) return;
  if (next.id !== project.id) disconnectRoom();
  if (!projects.some((p) => p.id === next.id)) projects.unshift(next);
  project = next;
  selection = projectSelection;
  audition = null;
  inspectorTab = "properties";
  timeMs = 0;
  history.past.length = 0;
  history.future.length = 0;
  navigate("studio", { pushRoute });
  scheduleThumbnails();
  if (roomMap[next.id] && !roomId) void joinRoom(roomMap[next.id]);
  void syncJobs();
  void syncGenerations();
}

function duplicateCurrentProject(sourceProject = project) {
  if (!sourceProject || guest) return;
  const clone = structuredClone(sourceProject);
  const slugBase = sourceProject.id
    .replace(/-copy-[a-z0-9]+$/i, "")
    .replace(/[^a-zA-Z0-9_-]/g, "-")
    .slice(0, 48);
  const suffix = Math.random().toString(36).slice(2, 6);
  clone.id = `${slugBase || "cut"}-copy-${suffix}`;
  clone.title = `${sourceProject.title} (Copy)`.slice(0, 65);
  clone.shots = clone.shots.map((shot) => ({
    ...shot,
    id: crypto.randomUUID(),
  }));
  projects.unshift(clone);
  persist();
  chooseProject(clone);
  toast(`Duplicated "${sourceProject.title}".`);
}

function deleteSavedProject(targetId) {
  if (guest || projects.length <= 1 || targetId === greenhouseProject.id) return;
  const idx = projects.findIndex((p) => p.id === targetId);
  if (idx < 0) return;
  const [removed] = projects.splice(idx, 1);
  delete roomMap[targetId];
  if (project.id === targetId) {
    disconnectRoom();
    project = projects[0];
    selection = projectSelection;
    timeMs = 0;
    history.past.length = 0;
    history.future.length = 0;
  }
  persist();
  renderView();
  syncUrl();
  toast(`Deleted "${removed.title}".`);
}

function setProject(next, record = true, remote = false) {
  if (!remote && readOnly) return;
  if (!remote && roomId && !room) {
    toast("Wait for the editing room to connect.");
    return;
  }
  const previous = project;
  if (record && !roomId) {
    history.past.push(project);
    if (history.past.length > 60) history.past.shift();
    history.future.length = 0;
  } else if (roomId && (record || remote)) {
    history.past.length = 0;
    history.future.length = 0;
  }
  const absoluteTime =
    previous.id === next.id
      ? previous.range.startMs + timeMs
      : next.range.startMs;
  const slidingMix =
    previous.id === next.id &&
    previous.trackId === next.trackId &&
    previous.range.startMs !== next.range.startMs &&
    next.range.startMs - previous.range.startMs ===
      next.range.endMs - previous.range.endMs;
  project = next;
  audition = null;
  const index = projects.findIndex((p) => p.id === next.id);
  if (index < 0) projects.unshift(next);
  else projects[index] = next;
  if (selected().kind === "project") selection = projectSelection;
  timeMs = clamp(
    slidingMix ? timeMs : absoluteTime - project.range.startMs,
    0,
    duration(),
  );
  persist();
  if (!remote) publishRoom();
  if (remote && (editingInput() || drag || canvasDrag || draggingMedia)) {
    pendingRemoteDraw = true;
    if (view === "studio" && !drag && !canvasDrag && !draggingMedia) {
      if (!document.activeElement.closest("#timeline-panel")) drawTimeline();
      attachPreview();
    }
    return;
  }
  pendingRemoteDraw = false;
  if (view === "studio") drawEditor();
  else if (!remote) renderView();
}

function navigate(next, { pushRoute = true } = {}) {
  if (guest) return;
  if (next !== view) audition = null;
  view = next;
  if (next === "create") draft.trackId = project.trackId;
  persist();
  renderView();
  syncUrl({ push: pushRoute });
}

function renderView() {
  preview?.destroy();
  preview = undefined;
  startingPreview = null;
  previewPlaying = false;
  if (guest && !guestReady) {
    app.innerHTML =
      header("studio", 0, access) +
      `<main class="common shared-state" role="status"><h1>${guestError ? "Guest access ended" : "Opening shared project"}</h1>${guestError ? `<p>${escape(guestError)}</p>` : ""}</main>`;
    decorate();
    return;
  }
  const markup =
    view === "create"
      ? createMode === "scratch"
        ? scratchScreen(scratch, assistantConfig, assets)
        : createScreen(
            tracks,
            draft,
            trackCover,
            createModes("library"),
            assets,
          )
      : view === "library"
        ? libraryScreen(projects, tracks, trackCover, cover)
        : editorShell(
            project,
            cover(),
            currentTrack(),
            history.past.length,
            history.future.length,
            access,
            { previewMuted, timeMs },
          );
  app.innerHTML =
    header(view, guest ? 0 : activeJobsCount(), {
      ...access,
      workspaceTheme,
    }) +
    markup +
    `
    <input id="media-input" type="file" accept="audio/*,image/jpeg,image/png,image/webp,video/mp4,video/webm,video/quicktime,.mov" multiple hidden>
    <dialog id="export-dialog" aria-labelledby="export-heading"></dialog>
    <dialog id="picker-dialog" aria-labelledby="picker-heading"></dialog>
    <dialog id="share-dialog" aria-labelledby="share-heading"></dialog>`;
  for (const dlg of app.querySelectorAll("dialog")) {
    dlg.addEventListener("close", () => {
      if (!suppressRouteSync) syncUrl();
    });
  }
  if (view === "studio") drawEditor();
  else decorate();
}

function drawProjectBar() {
  replacePanel(
    "#project-bar",
    projectBar(
      project,
      currentTrack(),
      roomId ? (room?.canUndo?.() ? 1 : 0) : history.past.length,
      roomId ? (room?.canRedo?.() ? 1 : 0) : history.future.length,
      cover(),
      {
        active: Boolean(roomId),
        label: roomLabel(),
        workspaceTheme,
        jobCount: guest ? 0 : activeJobsCount(),
        projects,
        ...access,
      },
    ),
  );
}

function drawMedia(decorated = visibleAssets()) {
  const sel = selected();
  replacePanel(
    "#media-panel",
    mediaPanel(
      mediaTab,
      visibleTracks(),
      decorated,
      project,
      trackCover,
      {
        ...access,
        canGenerateClip: !guest && assistantConfig.videoEnabled,
        selectedSceneName: sel.kind === "scene" ? sel.name : null,
      },
    ),
  );
}

function drawEditor() {
  drawProjectBar();
  drawPanels();
  attachPreview();
  updatePlayhead(timeMs, previewPlaying);
  drawWatch();
  decorate();
  syncUrl();
}

function drawPanels() {
  const decorated = visibleAssets();
  drawMedia(decorated);
  drawInspector(decorated);
  drawTimeline();
}

function drawInspector(decorated = visibleAssets()) {
  const panel = document.querySelector("#inspector-panel");
  const previousScroll = panel.querySelector(".assistant-scroll")?.scrollTop;
  const previewNodes = new Map(
    Array.from(
      panel.querySelectorAll(".generation-card :is(video,audio)"),
      (node) => [node.getAttribute("src"), node],
    ),
  );
  replacePanel(
    "#inspector-panel",
    inspector(
      inspectorTab,
      project,
      selected(),
      decorated,
      inspectorTab === "assistant" ? assistantMarkup() : "",
      {
        ...access,
        canTranscribe:
          !guest && !readOnly && assistantConfig.transcriptionEnabled,
        videoEnabled: assistantConfig.videoEnabled,
        transcription: currentTranscription(),
      },
    ),
  );
  const scroll = panel.querySelector(".assistant-scroll");
  if (scroll && previousScroll !== undefined) scroll.scrollTop = previousScroll;
  for (const node of panel.querySelectorAll(
    ".generation-card :is(video,audio)",
  )) {
    const preserved = previewNodes.get(node.getAttribute("src"));
    if (preserved) node.replaceWith(preserved);
  }
}

function replacePanel(selector, markup) {
  const panel = document.querySelector(selector);
  if (!panel) return;
  if (pendingButtonPress?.button && panel.contains(pendingButtonPress.button)) {
    pendingButtonPress.rebuilt = true;
  }
  const scrollSelectors = [
    ".panel-scroll",
    ".assistant-scroll",
    ".media-list",
    ".inspector-body",
    ".transcript-list",
  ];
  const savedScrolls = scrollSelectors
    .map((sel) => [sel, panel.querySelector(sel)?.scrollTop])
    .filter(([, top]) => top !== undefined && top > 0);
  const focused = panel.contains(document.activeElement)
    ? document.activeElement
    : null;
  const attributes = focused
    ?.getAttributeNames()
    .filter(
      (attribute) =>
        attribute.startsWith("data-") ||
        attribute === "role" ||
        (attribute === "value" && focused.type === "radio"),
    );
  const cursor =
    focused && typeof focused.selectionStart === "number"
      ? [
          focused.selectionStart,
          focused.selectionEnd,
          focused.selectionDirection,
        ]
      : null;
  panel.innerHTML = markup;
  for (const [sel, top] of savedScrolls) {
    const nextScroll = panel.querySelector(sel);
    if (nextScroll) nextScroll.scrollTop = top;
  }
  if (attributes?.length) {
    const match = attributes
      .map(
        (attribute) =>
          `[${attribute}="${CSS.escape(focused.getAttribute(attribute))}"]`,
      )
      .join("");
    const input = panel.querySelector(match);
    input?.focus({ preventScroll: true });
    if (cursor && input?.value === focused.value)
      input.setSelectionRange?.(...cursor);
  }
}

function sizeTimeline() {
  const tracklist = document.querySelector(".tracklist");
  if (!tracklist) return;
  const labelWidth = tracklist.querySelector(".lane-label").offsetWidth;
  const available = Math.max(260, tracklist.clientWidth - labelWidth - 12);
  tracklist
    .querySelector(".lanes")
    .style.setProperty(
      "--timeline-width",
      timelineZoom > 1 ? `${available * timelineZoom}px` : "",
    );
}

function drawTimeline() {
  const scrollLeft = document.querySelector(".tracklist")?.scrollLeft ?? 0;
  replacePanel(
    "#timeline-panel",
    timeline(
      project,
      currentTrack(),
      selected(),
      visibleAssets(),
      timeMs,
      timelineZoom,
      {
        ...access,
        canGenerateClip: !guest && assistantConfig.videoEnabled,
        canTranscribe: !guest && assistantConfig.transcriptionEnabled,
        mixBarOpen,
        overlaysOpen,
      },
    ),
  );
  sizeTimeline();
  document.querySelector(".tracklist").scrollLeft = scrollLeft;
  const follow = watching() && !watchLeader();
  const ruler = document.querySelector(".ruler");
  ruler.setAttribute("aria-disabled", follow);
  ruler.tabIndex = follow ? -1 : 0;
  decorate();
}

function measuredLayerBox(stage, stageRect, layer, fallbackBox) {
  if (!stage || !(stageRect?.width > 0) || !(stageRect?.height > 0))
    return fallbackBox;
  const el = stage.querySelector(
    `[data-studio-layers~="${CSS.escape(layer.id)}"]`,
  );
  if (!el) return fallbackBox;
  const rect = el.getBoundingClientRect();
  if (!(rect.width > 4) || !(rect.height > 4)) return fallbackBox;
  return {
    left: clamp((rect.left - stageRect.left) / stageRect.width, 0, 0.98),
    top: clamp((rect.top - stageRect.top) / stageRect.height, 0, 0.98),
    width: clamp(rect.width / stageRect.width, 0.04, 1),
    height: clamp(rect.height / stageRect.height, 0.025, 1),
  };
}

function drawCanvasSelection(draftProject = project) {
  const surface = document.querySelector("#canvas-selection");
  if (!surface) return;
  const banner = document.querySelector("#preview-audition");
  const bannerLabel = document.querySelector("#preview-audition-label");
  banner.hidden = !audition;
  if (bannerLabel) bannerLabel.textContent = audition?.label ?? "";
  else banner.textContent = audition?.label ?? "";
  if (canvasDrag) return;
  const scene = activeScene(draftProject, timeMs);
  const layers =
    audition || watching() ? [] : visibleLayersAt(draftProject, timeMs);
  const stage = document.querySelector("#preview-mount [data-studio-stage]");
  const stageRect = surface.getBoundingClientRect();
  const markup =
    `<button type="button" class="canvas-scene" data-select-kind="scene" data-select-id="${escape(scene.id)}" aria-pressed="${selection.kind === "scene" && selection.id === scene.id}" aria-label="Select scene ${escape(scene.name)}">${escape(scene.name)}</button>` +
    layers
      .map((layer) => {
        const kind = layer.id.startsWith("lyric:") ? "lyric" : "overlay";
        const active = selection.kind === kind && selection.id === layer.id;
        const box = measuredLayerBox(
          stage,
          stageRect,
          layer,
          layerBox(draftProject, layer),
        );
        const style = `left:${100 * box.left}%;top:${100 * box.top}%;width:${100 * box.width}%;height:${100 * box.height}%`;
        return `<div class="canvas-target ${active ? "selected" : ""}" data-canvas-layer="${escape(layer.id)}" style="${style}"><button type="button" ${readOnly ? "data-canvas-inspect" : "data-canvas-move"} data-select-kind="${kind}" data-select-id="${escape(layer.id)}" aria-label="Select ${escape(layer.label)} on canvas" aria-pressed="${active}">${active ? `<span>${escape(layer.label)}</span>` : ""}</button>${active && !readOnly ? `<button type="button" class="canvas-resize" data-canvas-resize aria-label="Resize ${escape(layer.label)}"></button>` : ""}</div>`;
      })
      .join("");
  if (surface.dataset.markup !== markup) {
    surface.dataset.markup = markup;
    surface.innerHTML = markup;
  }
}

function layerTiming(project, id, edge, delta) {
  const layer = readLayer(project, id);
  if (!layer) return project;
  const total = project.range.endMs - project.range.startMs;
  const shortest = 250;
  if (edge === "start")
    return updateLayer(project, id, {
      startMs: clamp(
        layer.startMs + delta,
        0,
        Math.max(0, layer.endMs - shortest),
      ),
    });
  if (edge === "end")
    return updateLayer(project, id, {
      endMs: clamp(
        layer.endMs + delta,
        Math.min(total, layer.startMs + shortest),
        total,
      ),
    });
  const length = Math.max(shortest, layer.endMs - layer.startMs);
  const startMs = clamp(layer.startMs + delta, 0, Math.max(0, total - length));
  return updateLayer(project, id, {
    startMs,
    endMs: Math.min(total, startMs + length),
  });
}

function changeLayerField(key, value, checked) {
  const id = selection.id;
  const layer = readLayer(project, id);
  if (!layer) return;
  const numeric = Number(value);
  let next = project;
  if (key === "position")
    next = updateLayer(project, id, { position: value || null, y: null });
  else if (key === "enabled" || key === "color")
    next = updateLayer(project, id, {
      [key]: key === "enabled" ? checked : value,
    });
  else if (Number.isFinite(numeric)) {
    if (key === "startMs" || key === "endMs")
      next = layerTiming(
        project,
        id,
        key === "startMs" ? "start" : "end",
        Math.round(numeric * 1000) - layer[key],
      );
    else if (["x", "y", "scale"].includes(key))
      next = updateLayer(project, id, {
        [key]: clamp(
          numeric / 100,
          key === "scale" ? 0.5 : 0,
          key === "scale" ? 2 : 1,
        ),
      });
  }
  if (next !== project) setProject(next);
}

function canvasPatch(interaction, event) {
  const dx = (event.clientX - interaction.x) / interaction.rect.width;
  const dy = (event.clientY - interaction.y) / interaction.rect.height;
  const { base, layer, mode } = interaction;
  if (mode === "resize") {
    const box = layerBox(base, layer);
    return {
      scale: clamp(
        layer.scale *
          (1 + (2 * dx) / box.width + dy / Math.max(0.1, box.height)),
        0.5,
        2,
      ),
    };
  }
  return { x: clamp(layer.x + dx, 0, 1), y: clamp(layer.y + dy, 0, 1) };
}

function previewCanvasPatch(interaction, patch) {
  const draft = updateLayer(interaction.base, interaction.layer.id, patch);
  const layer = readLayer(draft, interaction.layer.id);
  const box = layerBox(draft, layer);
  Object.assign(interaction.target.style, {
    left: 100 * box.left + "%",
    top: 100 * box.top + "%",
    width: 100 * box.width + "%",
    height: 100 * box.height + "%",
  });
  if (interaction.rendered) {
    const { rect } = interaction;
    const offsetX =
      ((layer.x - interaction.layer.x) * rect.width) / interaction.renderScale;
    const offsetY =
      ((layer.y - interaction.layer.y) * rect.height) / interaction.renderScale;
    interaction.rendered.style.translate = offsetX + "px " + offsetY + "px";
    interaction.rendered.style.scale = layer.scale / interaction.layer.scale;
  }
}

function finishCanvas(event) {
  const interaction = canvasDrag;
  if (
    !interaction ||
    (event?.pointerId !== undefined &&
      interaction.pointerId !== event.pointerId)
  )
    return;
  canvasDrag = null;
  if (interaction.control.hasPointerCapture(interaction.pointerId))
    interaction.control.releasePointerCapture(interaction.pointerId);
  interaction.target.style.cssText = interaction.inlineStyle;
  if (interaction.rendered) {
    interaction.rendered.style.translate = "";
    interaction.rendered.style.scale = "";
  }
  if (event?.type === "pointerup" && interaction.moved) {
    suppressCanvasClick = true;
    const current = readLayer(project, interaction.layer.id);
    const patch = canvasPatch(interaction, event);
    if (
      current &&
      Object.keys(patch).every((key) => current[key] === interaction.layer[key])
    ) {
      const next = updateLayer(project, current.id, patch);
      if (next !== project) {
        selection = {
          kind: current.kind === "lyric" ? "lyric" : "overlay",
          id: current.id,
        };
        if (inspectorTab !== "assistant") inspectorTab = "properties";
        setProject(next);
        return;
      }
    } else toast("The layer changed while you were dragging it.");
  }
  if (pendingRemoteDraw) {
    pendingRemoteDraw = false;
    drawEditor();
  } else drawCanvasSelection();
}

function setTimelineZoom(value) {
  const next = clamp(value, 1, 4);
  if (next === timelineZoom) return;
  timelineZoom = next;
  drawTimeline();
  const tracklist = document.querySelector(".tracklist");
  const ruler = tracklist.querySelector(".ruler");
  tracklist.scrollLeft =
    ruler.offsetWidth * clamp(timeMs / duration(), 0, 1) -
    (tracklist.clientWidth -
      tracklist.querySelector(".lane-label").offsetWidth) /
      2;
}

function updatePlayhead(currentMs, playing) {
  timeMs = currentMs;
  document.querySelector("#play-time").textContent = formatTime(timeMs);
  const fraction = clamp(timeMs / duration(), 0, 1);
  for (const mark of document.querySelectorAll(".playhead"))
    mark.style.left = `${100 * fraction}%`;
  const ruler = document.querySelector(".ruler");
  ruler?.setAttribute(
    "aria-valuenow",
    Math.round(Math.min(timeMs, duration())),
  );
  ruler?.setAttribute("aria-valuetext", formatTime(timeMs));
  if (playing && timelineZoom > 1 && ruler) {
    const tracklist = ruler.closest(".tracklist");
    const labelW = tracklist?.querySelector(".lane-label")?.offsetWidth ?? 0;
    const visibleW = (tracklist?.clientWidth ?? 0) - labelW;
    const playX = ruler.offsetWidth * fraction;
    if (
      tracklist &&
      visibleW > 80 &&
      (playX < tracklist.scrollLeft ||
        playX > tracklist.scrollLeft + visibleW - 36)
    ) {
      tracklist.scrollLeft = Math.max(0, playX - visibleW * 0.25);
    }
  }
  const placeholder = document.querySelector("#preview-placeholder");
  if (placeholder && !placeholder.hidden)
    setPreviewPoster(placeholder, audition?.project ?? project, timeMs);
  drawCanvasSelection();
  const button = document.querySelector("#play-button");
  if (previewPlaying !== playing) {
    const wasPlaying = previewPlaying;
    previewPlaying = playing;
    button.setAttribute("aria-label", playing ? "Pause (Space)" : "Play (Space)");
    button.title = playing ? "Pause (Space)" : "Play (Space)";
    button.innerHTML = icon(playing ? "pause" : "play");
    decorate();
    if (wasPlaying && !playing) syncUrl();
  }
}

function setPreviewPoster(placeholder, composition, at) {
  const { assetId } = activeScene(composition, at);
  const nextSrc =
    thumbnailSources(assetId).posterSrc ??
    (assets[assetId]?.kind === "image" ? assets[assetId].src : cover());
  if (placeholder.dataset.assetId === assetId && placeholder.getAttribute("src") === nextSrc)
    return;
  placeholder.dataset.assetId = assetId;
  placeholder.src = nextSrc;
}

function attachPreview() {
  const priorTime = timeMs;
  const shouldPlay = previewPlaying;
  const previous = preview;
  preview = null;
  previous?.destroy();
  const frame = document.querySelector("#preview-frame");
  const placeholder = document.querySelector("#preview-placeholder");
  const errorBox = document.querySelector("#preview-alert");
  const composition = audition?.project ?? project;
  const format = formats[composition.format];
  frame.style.setProperty("--aspect", `${format.width} / ${format.height}`);
  frame.dataset.format = composition.format;
  setPreviewPoster(placeholder, composition, priorTime);
  placeholder.hidden = false;
  errorBox.hidden = true;
  document.querySelector("#preview-detail").textContent =
    `${format.ratio}  ·  30 fps`;
  document.querySelector("#total-time").textContent = formatTime(
    composition.range.endMs - composition.range.startMs,
  );
  drawCanvasSelection();
  let hasDecodeError = false;
  const onError = (error) => {
    hasDecodeError = true;
    placeholder.hidden = false;
    errorBox.textContent = error.message ?? "Preview media is unavailable.";
    errorBox.hidden = false;
  };
  try {
    const attached = mountPreview(
      document.querySelector("#preview-mount"),
      composition,
      (id) => assets[id],
      {
        jitPlayback: sessionAccess.jitPlayback === true,
        initialTimeMs: priorTime,
        muted: previewMuted,
        onTimeUpdate: (event) => {
          if (attached !== preview) return;
          if (drag?.kind === "seek") return;
          if (room && watching() && !watchState.playing)
            updatePlayhead(
              clamp(room.reviewTimeMs(watchState), 0, duration()),
              false,
            );
          else updatePlayhead(event.timeMs, event.playing);
        },
        onError: (error) => {
          if (attached === preview) onError(error);
        },
      },
    );
    preview = attached;
    const startup = { attached, composition, placeholder, seek: null };
    startingPreview = startup;
    attached.setLoop(loop && !watching());
    void attached.ready
      .then(async () => {
        if (attached !== preview) return;
        if (watching()) {
          startingPreview = null;
          if (!hasDecodeError) placeholder.hidden = true;
          drawCanvasSelection();
          await applyWatch(attached);
          return;
        }
        while (startup.seek && attached === preview) {
          const requested = startup.seek;
          await requested;
          if (startup.seek === requested) break;
        }
        if (attached !== preview) return;
        startingPreview = null;
        if (!hasDecodeError) placeholder.hidden = true;
        drawCanvasSelection();
        if (shouldPlay) await attached.play();
      })
      .catch((error) => {
        if (attached === preview) {
          startingPreview = null;
          onError(error);
        }
      });
  } catch (error) {
    onError(error);
  }
}

function seek(ms) {
  if (!preview) return;
  if (watching()) {
    if (watchLeader()) void watchCommand("seek", ms);
    return;
  }
  const target = clamp(ms, 0, duration());
  updatePlayhead(target, previewPlaying);
  setPreviewPoster(
    document.querySelector("#preview-placeholder"),
    audition?.project ?? project,
    target,
  );
  const requested = preview.seek(target);
  if (startingPreview?.attached === preview) {
    startingPreview.seek = requested;
    setPreviewPoster(
      startingPreview.placeholder,
      startingPreview.composition,
      target,
    );
  }
  syncUrl();
  void requested.catch((error) => toast(error.message));
}

function rangeWith(patch) {
  if (Object.values(patch).some((value) => !Number.isFinite(value))) return;
  const next = changeRange(
    project,
    { ...project.range, ...patch },
    currentTrack().durationMs,
    assets,
  );
  if (next !== project) setProject(next);
}

function updateShot(patch, shouldDrawScene = true) {
  const shotId = selectedShotId();
  if (shouldDrawScene) {
    selection = { kind: "scene", id: shotId };
    if (inspectorTab !== "assistant") inspectorTab = "properties";
  }
  setProject({
    ...project,
    shots: project.shots.map((shot) =>
      shot.id === shotId ? { ...shot, ...patch } : shot,
    ),
  });
}

function setCue(patch) {
  const selectedCue = selectedCueIndex();
  if (selectedCue === null) return;
  const cues = project.lyrics.map((cue, index) => {
    if (index !== selectedCue) return cue;
    const next = { ...cue, ...patch };
    next.startMs = clamp(
      next.startMs,
      project.range.startMs,
      project.range.endMs - 250,
    );
    next.endMs = clamp(next.endMs, next.startMs + 250, project.range.endMs);
    if ("text" in patch) {
      const preserved = updateCueWords(
        { ...cue, startMs: next.startMs, endMs: next.endMs },
        patch.text,
      );
      if (preserved) next.words = preserved;
      else delete next.words;
    }
    return next;
  });
  setProject({ ...project, lyrics: cues });
}

function addCue() {
  const startMs =
    project.range.startMs + Math.min(Math.round(timeMs), duration() - 250);
  const endMs = Math.min(project.range.endMs, startMs + 2200);
  const cue = { id: crypto.randomUUID(), startMs, endMs, text: "New lyric" };
  const newIdx = project.lyrics.length;
  selection = { kind: "lyric", id: lyricLayerId(cue, newIdx) };
  if (inspectorTab !== "layers") inspectorTab = "properties";
  setProject({
    ...project,
    lyrics: [...project.lyrics, cue],
  });
  (
    document.querySelector(`[data-cue-inline="${newIdx}"]`) ??
    document.querySelector('[data-field="cue-text"]')
  )?.focus();
}

function useVisual(id, destination = assetUse, seamIndex = null) {
  const asset = assets[id];
  if (!asset || asset.kind === "audio") return;
  if (destination === "seam") {
    const existingIds = new Set(project.shots.map((shot) => shot.id));
    const next = insertShotAtSeam(
      project,
      id,
      asset.name,
      seamIndex ?? project.shots.length,
      asset,
    );
    if (next === project)
      return toast("Select a longer range to insert another clip.");
    const inserted =
      next.shots.find((shot) => !existingIds.has(shot.id)) ??
      next.shots[clamp(seamIndex ?? 0, 0, next.shots.length - 1)];
    selection = { kind: "scene", id: inserted.id };
    if (inspectorTab !== "assistant") inspectorTab = "properties";
    setProject(next);
  } else if (destination === "insert") {
    if (timeMs >= duration() - 250) {
      return useVisual(id, "append");
    }
    const existingIds = new Set(project.shots.map((shot) => shot.id));
    const atMs = project.range.startMs + Math.round(timeMs);
    const next = insertShotAt(project, id, asset.name, atMs, asset);
    if (next === project)
      return toast("Move the playhead inside a scene with room to insert.");
    const inserted =
      next.shots.find(
        (shot) => !existingIds.has(shot.id) && shot.assetId === id,
      ) ??
      next.shots.find((shot) => shot.assetId === id && shot.startMs >= atMs - 260) ??
      next.shots.at(-1);
    selection = { kind: "scene", id: inserted.id };
    if (inspectorTab !== "assistant") inspectorTab = "properties";
    setProject(next);
  } else if (destination === "append") {
    assetUse = "replace";
    const next = appendVisualShot(project, id, asset.name, asset);
    if (next === project) return toast("Select a longer range to add a scene.");
    selection = { kind: "scene", id: next.shots.at(-1).id };
    if (inspectorTab !== "assistant") inspectorTab = "properties";
    setProject(next);
  } else {
    const shot = project.shots.find((scene) => scene.id === selectedShotId());
    if (
      shot &&
      asset.kind === "video" &&
      Number.isFinite(asset.durationMs) &&
      asset.durationMs + 34 < shot.endMs - shot.startMs
    ) {
      toast("Scene trimmed to match clip duration.");
      const cappedEnd = shot.startMs + Math.max(250, Math.floor(asset.durationMs));
      const idx = project.shots.indexOf(shot);
      const shots = [...project.shots];
      shots[idx] = {
        ...shot,
        assetId: id,
        name: asset.name,
        sourceStartMs: 0,
        motion: "still",
        endMs: cappedEnd,
      };
      if (idx + 1 < shots.length) {
        shots[idx + 1] = { ...shots[idx + 1], startMs: cappedEnd };
      } else {
        const fallbackId = (project.look?.template === "cover"
          ? "glass-tides.jpg"
          : "night-platform.jpg");
        shots.push({
          id: crypto.randomUUID(),
          assetId: fallbackId,
          name: art[fallbackId]?.name ?? "Scene",
          startMs: cappedEnd,
          endMs: shot.endMs,
          motion: "push",
          sourceStartMs: 0,
        });
      }
      selection = { kind: "scene", id: shot.id };
      if (inspectorTab !== "assistant") inspectorTab = "properties";
      setProject({ ...project, shots });
      scheduleThumbnails();
      return;
    }
    updateShot({
      assetId: id,
      name: asset.name,
      sourceStartMs: 0,
      ...(asset.kind === "video" ? { motion: "still" } : {}),
    });
  }
  scheduleThumbnails();
}

async function togglePlay() {
  if (!preview) return;
  if (watching()) {
    if (watchLeader()) {
      if (!watchState.playing) void enableWatchAudio();
      void watchCommand(watchState.playing ? "pause" : "play");
    }
    return;
  }
  if (previewPlaying) return preview.pause();
  try {
    await preview.play();
  } catch (error) {
    toast(error.message);
  }
}

async function readAudioTrack(assetId, title, bytes) {
  const audio = new AudioContext();
  let samples;
  try {
    samples = await audio.decodeAudioData(bytes);
  } finally {
    await audio.close();
  }
  const durationMs = Math.floor(samples.duration * 1000);
  if (durationMs < 1000)
    throw new Error("Choose audio at least one second long.");
  const signal = samples.getChannelData(0);
  const peaks = Array.from({ length: 180 }, (_, index) => {
    let peak = 0;
    const start = Math.floor((index * signal.length) / 180);
    const end = Math.floor(((index + 1) * signal.length) / 180);
    for (let i = start; i < end; i += 5)
      peak = Math.max(peak, Math.abs(signal[i]));
    return peak;
  });
  return {
    id: assetId,
    title,
    audioAssetId: assetId,
    durationMs,
    peaks,
    lyrics: [],
    sections: [],
    range: { startMs: 0, endMs: Math.min(durationMs, 12000) },
  };
}

async function attachAutomaticWordLyrics(track) {
  if (!assistantConfig.transcriptionEnabled || !track?.audioAssetId) return;
  try {
    const { segments } = await jsonRequest("/api/assistant/transcribe", {
      assetId: track.audioAssetId,
    });
    const cues = transcriptCues(segments, {
      projectOriginMs: 0,
      durationMs: track.durationMs,
    });
    if (cues.length) track.lyrics = cues;
  } catch {
    // Keep the track ready for editing even if automatic transcription fails.
  }
}

async function generateScratchMedia(kind) {
  if (scratch.pending) return;
  const title = scratch.title.trim() || "Untitled Music Video";
  const prompt = (
    kind === "music"
      ? scratch.musicPrompt
      : kind === "video"
        ? scratch.videoPrompt
        : scratch.artworkPrompt
  ).trim();
  if (!prompt) return;
  scratch.pending = kind;
  scratch.error = null;
  renderView();
  try {
    if (kind === "music") {
      const { asset } = await jsonRequest("/api/assistant/music", {
        title,
        prompt,
      });
      const response = await fetch(asset.src);
      if (!response.ok)
        throw new Error("The generated audio could not be opened.");
      const track = await readAudioTrack(
        asset.id,
        title,
        await response.arrayBuffer(),
      );
      await attachAutomaticWordLyrics(track);
      assets[asset.id] = asset;
      tracks.push(track);
      scratch.track = track;
    } else {
      const asset = await generateVisual(
        kind,
        prompt,
        "portrait",
        "Opening shot",
      );
      assets[asset.id] = asset;
      scratch.artwork = asset;
      scheduleThumbnails();
    }
    persist();
  } catch (error) {
    scratch.error = error.message;
  } finally {
    scratch.pending = null;
    if (view === "create" && createMode === "scratch") renderView();
  }
}

async function generateVisual(kind, prompt, format, title) {
  const video = kind === "video";
  const { asset } = await jsonRequest(`/api/assistant/${kind}`, {
    prompt,
    format: video && format === "square" ? "landscape" : format,
    ...(video ? { title, durationSeconds: 8 } : {}),
  });
  return video
    ? { ...asset, durationMs: await readVideoDuration(asset.src) }
    : asset;
}

const EXT_MIMES = {
  mp3: "audio/mpeg",
  wav: "audio/wav",
  m4a: "audio/mp4",
  ogg: "audio/ogg",
  flac: "audio/flac",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  mp4: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
};

function inferFileMime(file) {
  if (file.type) return file.type;
  const ext = file.name?.split(".").pop()?.toLowerCase() ?? "";
  return EXT_MIMES[ext] ?? "application/octet-stream";
}

async function importFiles(
  files,
  destination = "library",
  targetScene = selectedShotId(),
  seamIndex = null,
) {
  if (guest) return;
  if (!files.length || picker.uploading) return;
  picker.uploading = true;
  drawPicker();
  let placed = false;
  let uploaded = 0;
  const activeId = project.id;
  for (const file of files) {
    try {
      const res = await fetch("/api/assets", {
        method: "POST",
        headers: {
          "Content-Type": inferFileMime(file),
          "X-Filename": encodeURIComponent(file.name),
        },
        body: file,
      });
      if (!res.ok)
        throw new Error((await res.json()).error || "Upload failed.");
      const result = await res.json();
      if (result.kind === "video")
        result.durationMs = await readVideoDuration(result.src);
      assets[result.id] = { ...result, name: file.name };
      if (roomId) roomAssets.add(result.id);
      if (result.kind === "audio") {
        const title =
          file.name.replace(/\.[^.]+$/, "").slice(0, 65) || "Imported track";
        const track = await readAudioTrack(
          result.id,
          title,
          await file.arrayBuffer(),
        );
        await attachAutomaticWordLyrics(track);
        tracks.push(track);
        if (view === "create") draft.trackId = track.id;
        if (!placed && destination === "master" && project.id === activeId) {
          applyTrack(track);
          placed = true;
        } else mediaTab = "tracks";
      } else {
        mediaTab = "visuals";
        if (
          !placed &&
          ["replace", "append", "seam", "insert"].includes(destination) &&
          project.id === activeId &&
          (destination !== "replace" ||
            project.shots.some((shot) => shot.id === targetScene))
        ) {
          if (destination === "replace")
            selection = { kind: "scene", id: targetScene };
          useVisual(result.id, destination, seamIndex);
          placed = true;
        }
      }
      uploaded += 1;
      persist();
      publishRoom();
    } catch (error) {
      toast(error.message);
    }
  }
  picker.uploading = false;
  if (uploaded) {
    if (view === "studio") drawPanels();
    if (view !== "studio" && !document.querySelector("#picker-dialog")?.open)
      renderView();
    toast(uploaded === 1 ? "Media imported." : `${uploaded} files imported.`);
    scheduleThumbnails();
  }
  drawPicker();
}

async function jsonRequest(url, body) {
  const response = await fetch(
    url,
    body === undefined
      ? undefined
      : {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        },
  );
  const data = await response.json();
  if (!response.ok)
    throw new Error(
      data.error || "The studio could not complete that request.",
    );
  return data;
}

function transcriptionKey() {
  const { assetId, durationMs, projectOriginMs } = project.audio;
  return JSON.stringify([
    generationProjectId(),
    roomId,
    assetId,
    durationMs,
    projectOriginMs,
  ]);
}

function currentTranscription() {
  return transcriptionDrafts.get(transcriptionKey());
}

function refreshTranscription(key) {
  if (
    view === "studio" &&
    (inspectorTab === "layers" ||
      (inspectorTab === "properties" && selection.kind === "master")) &&
    transcriptionKey() === key
  ) {
    drawInspector();
    decorate();
  }
}

async function transcribeTrack() {
  if (!assistantConfig.transcriptionEnabled) return;
  const key = transcriptionKey();
  if (
    inspectorTab !== "layers" &&
    !(inspectorTab === "properties" && selection.kind === "master")
  ) {
    inspectorTab = "layers";
    drawPanels();
    syncUrl();
  } else {
    drawPanels();
    syncUrl();
  }
  const existing = currentTranscription();
  if (existing?.status === "working" || existing?.cues?.length) return;
  const audio = { ...project.audio };
  const baseline = JSON.stringify(project.lyrics);
  transcriptionDrafts.set(key, { status: "working", mode: "transcribe" });
  refreshTranscription(key);
  try {
    const { segments } = await jsonRequest("/api/assistant/transcribe", {
      assetId: audio.assetId,
    });
    const cues = transcriptCues(segments, audio);
    transcriptionDrafts.set(key, {
      status: "ready",
      cues,
      baseline,
    });
    if (
      cues.length > 0 &&
      transcriptionKey() === key &&
      project.lyrics.length === 0 &&
      !watching() &&
      (!roomId || room)
    ) {
      applyTranscript(false);
      return;
    }
  } catch (error) {
    transcriptionDrafts.set(key, { status: "error", error: error.message });
  }
  refreshTranscription(key);
}

async function syncLyricsTiming() {
  if (!assistantConfig.transcriptionEnabled || !project.lyrics.length) return;
  if (watching()) return toast("Leave shared review before changing lyrics.");
  if (roomId && !room) return toast("Wait for the editing room to connect.");
  const key = transcriptionKey();
  if (currentTranscription()?.status === "working") return;
  if (inspectorTab !== "layers") {
    inspectorTab = "layers";
    drawPanels();
    syncUrl();
  }
  const audio = { ...project.audio };
  const sourceLyrics = structuredClone(project.lyrics);
  const baseline = JSON.stringify(project.lyrics);
  transcriptionDrafts.set(key, { status: "working", mode: "sync" });
  refreshTranscription(key);
  try {
    const { segments } = await jsonRequest("/api/assistant/transcribe", {
      assetId: audio.assetId,
      lyrics: sourceLyrics.map((cue) => cue.text),
    });
    const synced = transcriptCues(segments, audio);
    if (!synced.length) {
      transcriptionDrafts.set(key, {
        status: "error",
        error: "No vocals could be matched to these lyrics.",
      });
      refreshTranscription(key);
      return;
    }
    if (transcriptionKey() !== key) return;
    if (watching() || (roomId && !room)) {
      transcriptionDrafts.delete(key);
      refreshTranscription(key);
      return;
    }
    if (JSON.stringify(project.lyrics) !== baseline) {
      transcriptionDrafts.set(key, {
        status: "ready",
        cues: synced,
        baseline: JSON.stringify(project.lyrics),
        error:
          "The lyrics changed while syncing timing. Review before replacing them.",
      });
      refreshTranscription(key);
      return;
    }
    transcriptionDrafts.delete(key);
    const nextLyrics = synced.map((cue, idx) => ({
      ...cue,
      id: sourceLyrics[idx]?.id ?? cue.id,
    }));
    const hasWords = nextLyrics.some((cue) => cue.words?.length > 0);
    const next = {
      ...project,
      lyrics: nextLyrics,
      ...(hasWords && project.look.lyrics !== "karaoke"
        ? { look: { ...project.look, lyrics: "karaoke" } }
        : {}),
    };
    setProject(next);
    const wordCount = nextLyrics.reduce(
      (sum, cue) => sum + (cue.words?.length ?? 0),
      0,
    );
    toast(
      wordCount
        ? `Synced ${nextLyrics.length} lyric line${nextLyrics.length === 1 ? "" : "s"} (${wordCount} words) to audio.`
        : `Synced ${nextLyrics.length} lyric line${nextLyrics.length === 1 ? "" : "s"} to audio.`,
    );
  } catch (error) {
    transcriptionDrafts.set(key, { status: "error", error: error.message });
    refreshTranscription(key);
  }
}

function applyTranscript(merge = false) {
  const key = transcriptionKey();
  const draft = currentTranscription();
  if (draft?.status !== "ready" || !draft.cues.length) return;
  if (watching()) return toast("Leave shared review before changing lyrics.");
  if (roomId && !room) return toast("Wait for the editing room to connect.");
  const lyrics = JSON.stringify(project.lyrics);
  if (!merge && draft.baseline !== lyrics) {
    draft.baseline = lyrics;
    draft.error =
      "The lyrics changed while this transcript was open. Review before replacing them.";
    refreshTranscription(key);
    return;
  }
  const cleanedCues = draft.cues
    .map((cue) => ({ ...cue, text: String(cue.text ?? "").trim() }))
    .filter((cue) => cue.text.length > 0);
  if (!cleanedCues.length) return toast("Enter text for at least one line.");
  transcriptionDrafts.delete(key);
  const nextLyrics = merge
    ? [...project.lyrics, ...cleanedCues].sort(
        (a, b) => a.startMs - b.startMs,
      )
    : cleanedCues;
  const hasWords = cleanedCues.some((cue) => cue.words?.length > 0);
  const next = {
    ...project,
    lyrics: nextLyrics,
    ...(hasWords && project.look.lyrics !== "karaoke"
      ? { look: { ...project.look, lyrics: "karaoke" } }
      : {}),
  };
  if (!merge && project.layers) {
    const keptLayers = Object.fromEntries(
      Object.entries(project.layers).filter(([id]) => !id.startsWith("lyric:")),
    );
    if (Object.keys(keptLayers).length) next.layers = keptLayers;
    else delete next.layers;
  }
  setProject(next);
  const wordCount = cleanedCues.reduce(
    (sum, cue) => sum + (cue.words?.length ?? 0),
    0,
  );
  toast(
    merge
      ? "Transcript merged into lyrics."
      : wordCount
        ? `Synced ${cleanedCues.length} lyric line${cleanedCues.length === 1 ? "" : "s"} (${wordCount} words) to audio.`
        : "Transcript added to the lyrics track.",
  );
}

function applyTrack(track) {
  if (!track || track.id === project.trackId) return;
  const hadCustomLyrics = project.lyrics.length > 0 && !track.lyrics?.length;
  setProject(useMasterTrack(project, track));
  if (hadCustomLyrics) {
    toast("Master audio changed. Press Ctrl+Z to restore previous audio and lyrics.");
  }
}

function openPicker(
  destination = "library",
  kind = destination === "master" ? "audio" : "visual",
) {
  if (readOnly) return;
  const dialog = document.querySelector("#picker-dialog");
  picker.destination = destination;
  picker.kind = kind;
  picker.search = "";
  if (!dialog.open) {
    dialog.showModal();
    drawPicker();
    dialog.querySelector("[data-picker-search]")?.focus();
    return;
  }
  drawPicker();
}

function drawPicker() {
  const dialog = document.querySelector("#picker-dialog");
  if (!dialog?.open) return;
  const oldInput = dialog.querySelector("[data-picker-search]");
  const selection =
    oldInput === document.activeElement ? oldInput?.selectionStart : null;
  dialog.innerHTML = assetPicker({
    tracks: visibleTracks(),
    assets: visibleAssets(),
    ...access,
    ...picker,
  });
  if (selection !== null && selection !== undefined) {
    const nextInput = dialog.querySelector("[data-picker-search]");
    nextInput.focus({ preventScroll: true });
    nextInput.setSelectionRange(selection, selection);
  }
  decorate();
}

function placePickerAsset(id, kind) {
  const dialog = document.querySelector("#picker-dialog");
  dialog.close();
  if (kind === "audio") {
    const track = tracks.find((item) => item.id === id);
    if (!track) return;
    if (view === "create") {
      draft.trackId = id;
      renderView();
    } else if (view === "studio") applyTrack(track);
    else chooseProject(createProject(track));
  } else {
    if (view !== "studio") navigate("studio");
    useVisual(id, picker.destination === "append" ? "append" : "replace");
  }
}

function copySelection(role) {
  const input = role
    ? document.querySelector(
        `#share-dialog [data-guest-url="${CSS.escape(role)}"]`,
      )
    : document.querySelector('#share-dialog input[aria-label="Editing link"]');
  if (!input) return;
  const select = () => {
    input.select();
    toast("Copy the selected link.");
  };
  if (navigator.clipboard)
    void navigator.clipboard
      .writeText(input.value)
      .then(() => toast("Link copied."), select);
  else select();
}

function roomLabel() {
  if (roomStatus === "connected")
    return `Share · ${Math.max(1, roomPeople.length)}`;
  return roomStatus === "reconnecting" ? "Reconnecting" : "Shared";
}

function setRoomUrl() {
  syncUrl();
}

function currentRoomState(state = project) {
  const ids = guest
    ? guestAssets
    : new Set([
        state.audio.assetId,
        ...state.shots.map((shot) => shot.assetId),
        ...roomAssets,
      ]);
  return {
    project: state,
    track: currentTrack(),
    assets: Object.fromEntries(
      [...ids].filter((id) => assets[id]).map((id) => [id, assets[id]]),
    ),
  };
}

function publishRoom() {
  if (!room) return;
  try {
    room.publish(currentRoomState());
  } catch (error) {
    toast(error.message);
  }
}

function editingInput() {
  const focused = document.activeElement;
  return (
    /^(INPUT|TEXTAREA|SELECT)$/.test(focused?.tagName) &&
    Boolean(focused.closest("#inspector-panel, #project-bar, #timeline-panel"))
  );
}

const watching = () => Boolean(watchState && !watchDetached);
const watchLeader = () =>
  Boolean(room && watchState?.leaderId === room.clientId);

function drawWatch() {
  const dock = document.querySelector("#watch-review");
  if (!dock) return;
  const idleViewer = readOnly && !watchState;
  dock.hidden = !roomId || idleViewer;
  const canControl = roomStatus === "connected" && !watchPending;
  if (roomId && !idleViewer) {
    const button = (
      action,
      label,
      glyph,
      style = "secondary",
      disabled = false,
    ) =>
      `<button class="${style}" data-action="${action}" ${disabled ? "disabled" : ""}>${icon(glyph)} ${label}</button>`;
    let actions = readOnly
      ? ""
      : button(
          "start-watch",
          "Watch together",
          "monitor-play",
          "primary",
          !canControl,
        );
    let label = readOnly ? "Room playback" : "Watch with your room";
    if (watchState) {
      label = watchLeader()
        ? "You’re leading the review"
        : `Following ${escape(watchState.leaderName)}`;
      if (watchLeader())
        actions = button(
          "end-watch",
          "End review",
          "square",
          "secondary",
          !canControl,
        );
      else if (watchDetached) {
        label = `${escape(watchState.leaderName)} is reviewing`;
        actions = button(
          "follow-watch",
          "Join review",
          "monitor-play",
          "primary",
        );
      } else {
        actions =
          (watchAudio
            ? ""
            : button("watch-audio", "Enable audio", "volume-2")) +
          button(
            "detach-watch",
            readOnly ? "Browse independently" : "Back to editing",
            "panel-top",
          );
      }
    }
    const active = watching();
    const status =
      active && watchState.playing ? "Playing" : active ? "Paused" : label;
    dock.dataset.watching = active;
    dock.innerHTML = `<section class="watch-review" aria-label="Watch Together" data-active="${active}">
      <div class="watch-context">${icon(active ? "monitor-play" : "users")}<div><strong>${active ? "Watch Together" : label}</strong>${active ? `<span>${label} · ${status}</span>` : ""}</div></div>
      <div class="watch-actions">${actions}</div></section>`;
  } else {
    dock.replaceChildren();
    delete dock.dataset.watching;
  }
  const follow = watching() && !watchLeader();
  for (const control of document.querySelectorAll(
    ".transport [data-action='play'], .transport [data-action^='skip-']",
  ))
    control.disabled = follow || (watching() && !canControl);
  const loopButton = document.querySelector(".transport [data-action='loop']");
  if (loopButton) {
    loopButton.disabled = watching();
    loopButton.setAttribute("aria-pressed", loop && !watching());
  }
  const ruler = document.querySelector(".ruler");
  ruler?.setAttribute("aria-disabled", follow);
  decorate();
}

function receiveWatch(state) {
  const wasWatching = watching();
  watchState = state;
  if (watching() && audition) {
    audition = null;
    if (view === "studio") attachPreview();
  }
  if (!state) {
    watchDetached = false;
    watchAudio = false;
  }
  if (watching()) void applyWatch();
  else if (wasWatching) pauseWatch();
  drawWatch();
}

function pauseWatch() {
  watchApplying += 1;
  preview?.pause();
  preview?.setLoop(loop);
}

async function applyWatch(attached = preview) {
  if (!watching() || !attached || !room || drag?.kind === "seek") return;
  const command = ++watchApplying;
  const state = watchState;
  const current = () => command === watchApplying && attached === preview;
  const position = () => clamp(room.reviewTimeMs(state), 0, duration());
  try {
    if (!state.playing) updatePlayhead(position(), false);
    await attached.ready;
    if (!current()) return;
    attached.setLoop(false);
    const target = position();
    attached.pause();
    await attached.seek(target, { settle: !state.playing });
    if (!current() || !state.playing || target >= duration() - 34) return;
    if (position() - target > 120) {
      await attached.seek(position(), { settle: false });
      if (!current()) return;
    }
    await attached.play();
  } catch {
    if (current()) toast("The shared preview could not catch up.");
  }
}

async function enableWatchAudio() {
  try {
    await preview?.enableAudio();
    watchAudio = true;
    drawWatch();
  } catch {
    toast("Audio could not start in this browser.");
  }
}

async function watchCommand(action, target) {
  if (!room || roomStatus !== "connected") return;
  if (watchPending) {
    if (action === "seek" && watching() && watchLeader())
      queuedWatchSeek = target;
    return;
  }
  const session = room;
  watchPending = true;
  drawWatch();
  try {
    await session.review(
      action,
      target === undefined
        ? undefined
        : Math.round(clamp(target, 0, duration())),
    );
  } catch (error) {
    if (room === session) toast(error.message);
  } finally {
    if (room === session) {
      watchPending = false;
      const seekTarget = queuedWatchSeek;
      queuedWatchSeek = undefined;
      if (seekTarget !== undefined && watching() && watchLeader()) {
        void watchCommand("seek", seekTarget);
      } else drawWatch();
    }
  }
}

function drawShare() {
  const dialog = document.querySelector("#share-dialog");
  const focused = document.activeElement;
  if (
    dialog?.open &&
    !focused?.matches('[data-field="room-name"], [data-guest-url]')
  ) {
    replacePanel(
      "#share-dialog",
      sharePanel({
        roomId,
        status: roomStatus,
        localName,
        defaultName:
          roomPeople.find((p) => p.id === room?.clientId)?.name ??
          (guest ? "Guest" : "Editor"),
        people: roomPeople,
        clientId: room?.clientId,
        inviteUrl: roomId
          ? new URL("/?room=" + roomId, location.origin).href
          : location.href,
        pending: roomPending,
        workspaceTheme,
        guest,
        guestSharing,
        links,
        linksPending,
        linksError,
        confirmRevokeRole,
      }),
    );
    decorate();
  }
  const label = document.querySelector(".share-trigger");
  if (label) {
    label.innerHTML = `${icon("users")} ${guest ? "People" : roomId ? escape(roomLabel()) : "Share"}`;
    decorate();
  }
}

async function requestGuestLinks(method = "GET", role) {
  if (!guestSharing || !roomId || linksPending) return;
  const target = roomId;
  const epoch = roomEpoch;
  linksPending = true;
  linksError = "";
  drawShare();
  try {
    const url = `/api/rooms/${target}/links${method === "DELETE" ? `?role=${encodeURIComponent(role)}` : ""}`;
    const response = await fetch(url, {
      method,
      cache: "no-store",
      ...(method === "POST"
        ? {
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ role }),
          }
        : {}),
    });
    const result = await response.json();
    if (!response.ok)
      throw new Error(result.error || "Guest links could not be updated.");
    if (epoch === roomEpoch) links = result.links;
  } catch (error) {
    if (epoch === roomEpoch) linksError = error.message;
  } finally {
    if (epoch === roomEpoch) {
      linksPending = false;
      drawShare();
    }
  }
}

function disconnectRoom() {
  roomEpoch += 1;
  room?.close();
  room = null;
  roomPeople = [];
  roomStatus = "local";
  roomId = null;
  roomAssets = new Set();
  guestAssets = new Set();
  links = null;
  linksPending = false;
  linksError = "";
  roomPending = false;
  watchPending = false;
  queuedWatchSeek = undefined;
  receiveWatch(null);
  if (!guest) setRoomUrl(null);
}

async function joinRoom(id) {
  const target = String(id).toLowerCase();
  if (!/^[a-f0-9]{32}$/.test(target)) {
    toast("This editing link is invalid.");
    return;
  }
  disconnectRoom();
  const epoch = roomEpoch;
  roomId = target;
  setRoomUrl(target);
  roomStatus = "connecting";
  drawShare();
  try {
    const connection = await connectRoom(target, {
      name: localName,
      onState(state) {
        if (epoch !== roomEpoch) return;
        const firstProject = project.id !== state.project.id;
        Object.assign(assets, state.assets);
        guestAssets = new Set(Object.keys(state.assets));
        scheduleThumbnails();
        roomAssets = new Set(
          Object.keys(state.assets).filter((id) =>
            assets[id].src.startsWith("/api/assets/"),
          ),
        );
        const index = tracks.findIndex((track) => track.id === state.track.id);
        if (index < 0) tracks.push(state.track);
        else if (!demoTracks.some((track) => track.id === state.track.id))
          tracks[index] = state.track;
        roomMap[state.project.id] = target;
        if (firstProject) {
          timeMs = 0;
          selection = projectSelection;
          history.past.length = 0;
          history.future.length = 0;
        }
        if (guest && !guestReady) {
          guestReady = true;
          project = state.project;
          renderView();
        } else setProject(state.project, false, true);
        drawShare();
        if (!guest) {
          if (firstProject) void syncJobs();
          void syncGenerations();
        }
      },
      onPresence(people) {
        if (epoch !== roomEpoch) return;
        roomPeople = people;
        drawShare();
      },
      onReview(state) {
        if (epoch === roomEpoch) receiveWatch(state);
      },
      onStatus(status, error) {
        if (epoch !== roomEpoch) return;
        if (guest && status === "revoked") {
          disconnectRoom();
          guestReady = false;
          guestError = error?.message || "Ask the host for a new link.";
          renderView();
          return;
        }
        roomStatus = status;
        if (status === "error" && error) toast(error.message ?? String(error));
        drawShare();
        drawWatch();
      },
    });
    if (epoch !== roomEpoch) return connection.close();
    room = connection;
    drawShare();
    drawWatch();
    if (document.querySelector("#share-dialog")?.open) void requestGuestLinks();
    if (watching()) void applyWatch();
  } catch (error) {
    if (epoch === roomEpoch) {
      disconnectRoom();
      if (guest) {
        guestReady = false;
        guestError = error.message;
        renderView();
      } else {
        drawShare();
        toast(error.message);
      }
    }
  }
}

async function startRoom() {
  if (roomPending) return;
  roomPending = true;
  const sourceProjectId = project.id;
  drawShare();
  try {
    const id = await createRoom(currentRoomState());
    if (project.id === sourceProjectId) await joinRoom(id);
  } catch (error) {
    toast(error.message);
  } finally {
    roomPending = false;
    drawShare();
  }
}

const assistantOptions = () => ({
  assets,
  trackDurationMs: currentTrack().durationMs,
});
const generationProjectId = () =>
  roomId ? project.id : project.id + "." + localGenerationKey;
const currentGenerationJobs = () =>
  [...generationJobs.values()]
    .filter(
      (job) =>
        job.projectId === generationProjectId() &&
        (job.roomId ?? null) === roomId,
    )
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
const renderJobActive = (job) =>
  !["complete", "failed", "aborted", "canceled", "uncertain"].includes(
    job.status,
  );
const activeJobsCount = () =>
  jobs.filter(
    (job) =>
      (!job.projectId || job.projectId === project.id) && renderJobActive(job),
  ).length +
  currentGenerationJobs().filter((job) =>
    ["queued", "running"].includes(job.status),
  ).length;

function drawJobCount() {
  for (const count of document.querySelectorAll("[data-queue-count]")) {
    count.textContent = activeJobsCount() || "";
  }
}

function assistantTarget() {
  return assistantFor().wholeProject
    ? readSelection(project, projectSelection)
    : selected();
}

function timelineClipScope(state, placement = state.timelinePlacement) {
  return captureTakeTarget(project, {
    kind: "timeline",
    placement,
    startMs: state.timelineClipStartMs,
    name: placement === "append" ? "After last clip" : "Timeline clip",
  });
}

function assistantMarkup() {
  const state = assistantFor();
  const timeline = state.mode === "video" && state.timelineClipStartMs != null;
  const timelineAppendMs = timeline ? timelineAppendCapacity(project) : 0;
  const timelineCanAppend = timeline && timelineAppendMs > 0;
  const placement =
    timelineCanAppend && state.timelinePlacement === "append"
      ? "append"
      : "playhead";
  const target =
    state.mode === "music"
      ? readSelection(project, { kind: "master" })
      : assistantTarget();
  const currentJobs = currentGenerationJobs().filter(
    (job) => job.kind === state.mode,
  );
  const pending = [...generationSubmissions.values()].filter(
    (request) =>
      request.projectId === generationProjectId() &&
      (request.roomId ?? null) === roomId &&
      request.kind === state.mode,
  );
  const takeLabel = (job) => {
    const asset = job.result?.asset;
    if (!asset) return null;
    if (
      job.target?.kind === "scene" &&
      project.shots.find((shot) => shot.id === job.target.id)?.assetId ===
        asset.id
    )
      return { current: true };
    if (
      job.target?.kind === "timeline" &&
      project.shots.some((shot) => shot.id === timelineTakeSceneId(job))
    )
      return { current: true };
    if (job.target?.kind === "master" && project.audio.assetId === asset.id)
      return { current: true };
    try {
      resolveTakeTarget(project, job);
      return { available: !watching() };
    } catch (error) {
      return { message: error.message };
    }
  };
  return assistantPanel({
    ...state,
    ...assistantConfig,
    selectionLabel: timeline
      ? placement === "append"
        ? "After last clip"
        : "Timeline · " +
          formatTime(state.timelineClipStartMs - project.range.startMs)
      : selectionLabel(target),
    targetKind: timeline ? "timeline" : target.kind,
    targetId: target.id,
    timelinePlacement: placement,
    timelineCanAppend,
    timelineAppendMs,
    selectedLabel: selectionLabel(selected()),
    proposalPreview: audition?.kind === "proposal",
    auditionId: audition?.id,
    watching: watching(),
    jobs: currentJobs.map((job) => {
      const asset = job.result?.asset;
      const result =
        asset?.kind === "video"
          ? {
              ...job.result,
              asset: { ...asset, ...thumbnailSources(asset.id) },
            }
          : job.result;
      return { ...job, result, placement: takeLabel(job) };
    }),
    pendingSubmissions: pending,
    projectFormat: project.format,
    suggestedDuration:
      target.kind === "scene"
        ? clamp(Math.ceil((target.endMs - target.startMs) / 1000), 3, 15)
        : 8,
  });
}

function refreshAssistant({ scroll = false } = {}) {
  if (view !== "studio" || inspectorTab !== "assistant") return;
  drawInspector();
  if (scroll) {
    const body = document.querySelector(".assistant-scroll");
    body.scrollTop = body.scrollHeight;
  }
  decorate();
}

function pushChat(conversation, turn) {
  conversation.messages.push(turn);
  conversation.messages.splice(
    0,
    Math.max(0, conversation.messages.length - 30),
  );
}

async function askAssistant(mode, form) {
  if (mode !== "edit") return submitGeneration(mode, form);
  const conversation = assistantFor();
  const message = (conversation.drafts.edit ?? "").trim();
  if (!message || conversation.pending) return;
  const snapshot = structuredClone(project);
  const target = assistantTarget();
  const history = conversation.messages.slice(-6);
  const context = {
    kind: target.kind,
    id: target.kind === "lyric" ? target.object.id : target.id,
  };
  const options = assistantOptions();
  conversation.pending = true;
  conversation.error = null;
  conversation.proposal = null;
  pushChat(conversation, {
    role: "user",
    text: message,
    target: selectionLabel(target),
  });
  conversation.drafts.edit = "";
  if (audition) clearAudition();
  persist();
  refreshAssistant({ scroll: true });
  try {
    const result = await jsonRequest("/api/assistant", {
      message,
      history,
      project: snapshot,
      target: context,
      selectedShotId: target.kind === "scene" ? target.id : undefined,
      trackDurationMs: options.trackDurationMs,
      assets: Object.fromEntries(
        Object.entries(assets).map(([id, asset]) => [
          id,
          { name: asset.name, kind: asset.kind },
        ]),
      ),
    });
    if (result.operations.length) {
      const { changes } = previewAssistantEdits(
        snapshot,
        result.operations,
        options,
      );
      if (changes.length) {
        pushChat(conversation, { role: "assistant", text: result.message });
        conversation.proposal = {
          snapshot,
          operations: result.operations,
          changes,
          targetLabel: selectionLabel(target),
          at: Math.max(0, target.startMs),
          endAt: target.endMs,
        };
      } else {
        pushChat(conversation, {
          role: "assistant",
          text: "Those settings are already active on the current cut.",
        });
      }
    } else {
      pushChat(conversation, { role: "assistant", text: result.message });
    }
  } catch (error) {
    conversation.error = error.message;
    conversation.drafts.edit ||= message;
  } finally {
    conversation.pending = false;
    persist();
    if (project.id === snapshot.id) refreshAssistant({ scroll: true });
  }
}

function startAudition(kind, label, next, startMs, id) {
  if (watching())
    return toast("Leave shared playback to audition a change privately.");
  previewPlaying = false;
  audition = { kind, project: next, label, id };
  if (startMs !== undefined)
    timeMs = clamp(startMs, 0, next.range.endMs - next.range.startMs - 34);
  attachPreview();
  updatePlayhead(timeMs, false);
  refreshAssistant();
}

function clearAudition() {
  if (!audition) return;
  audition = null;
  previewPlaying = false;
  timeMs = clamp(timeMs, 0, duration());
  attachPreview();
  updatePlayhead(timeMs, false);
}

function applyProposal(previewOnly = false) {
  const state = assistantFor();
  const proposal = state.proposal;
  if (!proposal) return;
  if (!previewOnly && roomId && !room)
    return toast("Wait for the editing room to connect.");
  try {
    const next = applyScopedAssistantEdits(
      project,
      proposal.snapshot,
      proposal.operations,
      assistantOptions(),
    );
    state.error = null;
    if (previewOnly) {
      const at =
        timeMs >= proposal.at && timeMs < proposal.endAt ? timeMs : proposal.at;
      startAudition("proposal", "Proposed edit · local preview", next, at);
      return;
    }
    state.proposal = null;
    pushChat(state, {
      role: "assistant",
      text:
        "Applied " +
        proposal.changes.map((change) => change.label).join(", ") +
        ".",
      target: proposal.targetLabel,
    });
    setProject(next);
    toast("Assistant edits applied.");
  } catch (error) {
    state.error = error.message;
    if (proposal) proposal.stale = true;
    clearAudition();
    persist();
    refreshAssistant();
  }
}

async function submitGeneration(kind, form) {
  const state = assistantFor();
  const fields = new FormData(form);
  const prompt = String(fields.get("prompt") ?? "").trim();
  if (!prompt) return;
  if (roomId && !room) return toast("Wait for the editing room to connect.");
  const target =
    kind === "music"
      ? { kind: "master", name: "Master audio" }
      : assistantTarget();
  const timeline = kind === "video" && state.timelineClipStartMs != null;
  let scope;
  try {
    scope = timeline
      ? timelineClipScope(
          state,
          fields.get("placement") === "append" ? "append" : "playhead",
        )
      : captureTakeTarget(project, {
          kind: target.kind,
          id: target.id,
          name: target.name,
        });
  } catch (error) {
    return toast(error.message);
  }
  const request = {
    requestId: crypto.randomUUID(),
    projectId: generationProjectId(),
    roomId: roomId ?? undefined,
    kind,
    prompt,
    title:
      String(fields.get("title") ?? "").trim() ||
      (timeline
        ? "Generated clip"
        : kind === "music"
          ? "Score take"
          : target.kind === "scene"
            ? target.name + " take"
            : "Generated visual"),
    ...(kind === "music" ? {} : { format: fields.get("framing") }),
    ...(kind === "video"
      ? { durationSeconds: Number(fields.get("duration")) }
      : {}),
    ...scope,
  };
  state.drafts[kind] = "";
  await sendGeneration(request);
}

async function sendGeneration(request) {
  const { submitting, error: priorError, ...payload } = request;
  const key = request.requestId;
  generationSubmissions.set(key, { ...payload, submitting: true });
  persist();
  refreshAssistant();
  const genScroll = document.querySelector(".assistant-generation-scroll");
  if (genScroll) genScroll.scrollTop = 0;
  try {
    const job = await jsonRequest("/api/generations", payload);
    rememberGeneration(job);
    generationSubmissions.delete(key);
  } catch (error) {
    generationSubmissions.set(key, {
      ...payload,
      submitting: false,
      error: error.message,
    });
  } finally {
    persist();
    drawJobCount();
    refreshAssistant();
    void syncGenerations();
  }
}

function rememberGeneration(job) {
  const previous = generationJobs.get(job.id);
  if (previous?.updatedAt === job.updatedAt && previous.status === job.status)
    return false;
  generationJobs.set(job.id, job);
  generationSubmissions.delete(job.requestId);
  const asset = job.result?.asset;
  if (asset && !assets[asset.id]) {
    assets[asset.id] = asset;
    scheduleThumbnails();
  }
  return true;
}

async function syncGenerations() {
  if (guest) return;
  clearTimeout(generationTimer);
  const epoch = ++generationSync;
  const params = new URLSearchParams({ projectId: generationProjectId() });
  if (roomId) params.set("roomId", roomId);
  try {
    const { jobs: remoteJobs } = await jsonRequest(
      "/api/generations?" + params,
    );
    if (generationSync !== epoch) return;
    const changed = remoteJobs.map(rememberGeneration).some(Boolean);
    if (changed) {
      persist();
      drawJobCount();
      const dialog = document.querySelector("#export-dialog");
      if (dialog?.open && dialog.dataset.jobsOnly === "true") drawExport();
      if (view === "studio") {
        drawMedia();
        refreshAssistant();
        decorate();
      }
    }
  } catch {
    // A temporarily unreachable queue retains the known job status.
  } finally {
    if (generationSync === epoch)
      generationTimer = setTimeout(syncGenerations, 2200);
  }
}

async function retryGeneration(id) {
  try {
    rememberGeneration(
      await jsonRequest(
        "/api/generations/" + encodeURIComponent(id) + "/retry",
        {},
      ),
    );
    drawJobCount();
    refreshAssistant();
    void syncGenerations();
  } catch (error) {
    toast(error.message);
  }
}

async function selectTake(id, previewOnly) {
  if (roomId && !room) return toast("Wait for the editing room to connect.");
  const job = generationJobs.get(id);
  if (!job?.result?.asset) return;
  const projectId = project.id;
  const scopeId = generationProjectId();
  try {
    let asset = assets[job.result.asset.id] ?? job.result.asset;
    if (asset.kind === "video" && !Number.isFinite(asset.durationMs)) {
      asset = { ...asset, durationMs: await readVideoDuration(asset.src) };
      assets[asset.id] = asset;
    }
    let track;
    if (asset.kind === "audio") {
      track = tracks.find((item) => item.audioAssetId === asset.id);
      if (!track) {
        const response = await fetch(asset.src);
        if (!response.ok) throw new Error("The score could not be opened.");
        track = await readAudioTrack(
          asset.id,
          asset.name,
          await response.arrayBuffer(),
        );
      }
    }
    if (project.id !== projectId || scopeId !== generationProjectId()) return;
    const target = resolveTakeTarget(project, job);
    let next;
    if (track) {
      if (project.range.endMs > track.durationMs)
        throw new Error(
          "The score is too short for this excerpt. It is still available in Media.",
        );
      next = {
        ...project,
        trackId: track.id,
        mixRevisionId: track.id + "-01",
        audio: {
          assetId: track.audioAssetId,
          durationMs: track.durationMs,
          projectOriginMs: 0,
        },
      };
      if (!previewOnly && !tracks.some((item) => item.id === track.id))
        tracks.push(track);
    } else {
      next = useVisualTake(project, job, asset);
    }
    const placed =
      job.target?.kind === "timeline"
        ? next.shots.find((shot) => shot.id === target.id)
        : target;
    if (previewOnly) {
      const start = track ? timeMs : placed.startMs - project.range.startMs;
      const end = track ? duration() : placed.endMs - project.range.startMs;
      startAudition(
        "take",
        "Audition · " + asset.name,
        next,
        timeMs >= start && timeMs < end ? timeMs : start,
        id,
      );
    } else {
      if (roomId) roomAssets.add(asset.id);
      selection = track ? { kind: "master" } : { kind: "scene", id: target.id };
      setProject(next);
      if (job.target?.kind === "timeline")
        seek(placed.startMs - next.range.startMs);
      toast(
        job.target?.kind === "timeline"
          ? "Clip added to the timeline."
          : "Take applied.",
      );
      if (track && assistantConfig.transcriptionEnabled) {
        void transcribeTrack();
      }
    }
  } catch (error) {
    toast(error.message);
  }
}

function openJobs(renderOnly = false) {
  const dialog = document.querySelector("#export-dialog");
  if (!dialog.open) {
    exportMode = cloudEnabled ? "cloud" : "local";
    exportFormat = project.format;
    batchFormats.clear();
    batchFormats.add(project.format);
    dialog.showModal();
  }
  dialog.dataset.jobsOnly = renderOnly ? "true" : "false";
  drawExport();
  syncUrl();
  void syncJobs();
  monitorCloud();
}

const jobNames = {
  preparing: "Preparing media",
  submitting: "Submitting",
  reconciling: "Checking submission",
  queued: "Queued",
  rendering: "Rendering",
  complete: "Ready",
  failed: "Failed",
  uncertain: "Submission interrupted",
  aborted: "Canceled",
  canceled: "Canceled",
};
function jobMarkup(job) {
  const ready = job.status === "complete" && job.downloadUrl;
  const stop = job.mode === "local" && job.status === "rendering";
  const canRetry =
    job.mode === "cloud" &&
    (job.canRetry === true ||
      job.status === "uncertain" ||
      (job.status === "failed" && !job.id));
  return `<article class="job" data-job-card="${escape(job.requestId)}">
    <div class="job-top"><strong>${escape(job.title)} · ${formats[job.format]?.ratio ?? "MP4"}</strong><span>${escape(jobNames[job.status] ?? job.status)}</span></div>
    <p>${job.mode === "cloud" ? "Editframe Cloud" : "Editframe · this browser"}${job.renderId ? ` <span class="job-id">· ${escape(job.renderId)}</span>` : ""}</p>
    ${job.status === "rendering" ? `<progress max="1" value="${job.progress ?? 0}" aria-label="Rendering progress"></progress>` : ""}
    ${job.error ? `<p role="status">${escape(job.error)}</p>` : ""}
    ${
      ready
        ? `<video src="${escape(job.downloadUrl)}" controls playsinline preload="metadata"></video>
      <div class="job-links"><a href="${escape(job.downloadUrl)}" download="${escape(job.title)}.mp4">Download MP4</a><p>${job.width} × ${job.height} · ${((job.durationMs ?? 0) / 1000).toFixed(1)} s</p></div>`
        : ""
    }
    ${stop ? '<button type="button" class="secondary" data-action="cancel-local">Cancel</button>' : ""}
    ${job.canCancel ? `<button type="button" class="secondary" data-cancel-cloud="${escape(job.id)}">Cancel queued render</button>` : ""}
    ${canRetry ? `<button type="button" class="secondary" data-retry="${escape(job.requestId)}">Retry render</button>` : ""}
  </article>`;
}

function drawExport() {
  const dialog = document.querySelector("#export-dialog");
  drawJobCount();
  if (!dialog?.open) return;
  const jobsOnly = dialog.dataset.jobsOnly === "true";
  const visibleJobs = jobs.filter(
    (job) => !job.projectId || job.projectId === project.id,
  );
  const active = visibleJobs.filter(renderJobActive);
  const mediaJobs = jobsOnly ? currentGenerationJobs().slice(0, 8) : [];
  const disabled =
    acceptingBatch ||
    (exportMode === "local" && localBusy) ||
    (exportMode === "cloud" && !batchFormats.size);
  const readyCount = visibleJobs.filter(
    (job) => job.status === "complete",
  ).length;
  const previous = new Map(
    Array.from(dialog.querySelectorAll("video"), (v) => [
      v.getAttribute("src"),
      v,
    ]),
  );
  const rangeLabel = `${escape(project.title)} · ${((project.range.endMs - project.range.startMs) / 1000).toFixed(1)} s (${formatTime(project.range.startMs, false)}–${formatTime(project.range.endMs, false)})`;
  dialog.innerHTML = `<div class="dialog-inner">
    <div class="dialog-head"><div><h2 id="export-heading">${jobsOnly ? "Project jobs" : "Export video"}</h2><p class="property-origin">${rangeLabel}</p></div>${iconButton("close-export", "x", "Close")}</div>
    ${mediaJobs.length ? `<div class="jobs media-jobs"><h3>Media generation</h3>${mediaJobs.map((job) => `<button type="button" class="secondary media-job-link" data-open-generation="${escape(job.id)}"><strong>${escape(job.title)}</strong><span>${job.status === "running" ? "Generating" : escape(jobNames[job.status] ?? "Pending")}</span></button>`).join("")}</div>` : ""}
    ${
      !jobsOnly
        ? `<div class="dialog-options">
      ${
        exportMode === "local"
          ? `<label>Format<select data-field="export-format">${Object.entries(
              formats,
            )
              .map(
                ([id, f]) =>
                  `<option value="${id}" ${id === exportFormat ? "selected" : ""}>${f.label} · ${f.width}×${f.height}</option>`,
              )
              .join("")}</select></label>`
          : ""
      }
      <label>Renderer<select data-field="export-mode">
        <option value="local" ${exportMode === "local" ? "selected" : ""}>This browser</option>
        <option value="cloud" ${exportMode === "cloud" ? "selected" : ""} ${!cloudEnabled || guest ? "disabled" : ""}>Editframe Cloud${!cloudEnabled || guest ? " (unavailable)" : ""}</option>
      </select></label>
    </div>
    ${guest ? "" : cloudEnabled ? "" : '<p class="info-strip">Cloud rendering is unavailable on this server. Use This browser to render an MP4 directly.</p>'}
    ${
      exportMode === "cloud"
        ? `<fieldset class="queue-formats"><legend>Cloud renditions</legend>${Object.entries(
            formats,
          )
            .map(
              ([id, f]) =>
                `<label><input type="checkbox" data-queue-format="${id}" ${batchFormats.has(id) ? "checked" : ""}> ${f.label}</label>`,
            )
            .join("")}</fieldset>`
        : ""
    }
    <div class="dialog-actions"><button type="button" class="primary" data-action="start-export" ${disabled ? "disabled" : ""}>${icon("clapperboard")} ${exportMode === "local" ? "Render MP4" : acceptingBatch ? "Queuing…" : `Queue ${batchFormats.size} MP4${batchFormats.size === 1 ? "" : "s"}`}</button></div>`
        : ""
    }
    ${jobsOnly ? "<h3>Video renders</h3>" : ""}<div class="queue-summary"><span>${active.length} active</span><span>${readyCount} ready</span></div>
    <div class="jobs">${visibleJobs.slice(0, 25).map(jobMarkup).join("") || '<p class="empty">Rendered videos will appear here.</p>'}</div></div>`;
  for (const video of dialog.querySelectorAll("video")) {
    const existing = previous.get(video.getAttribute("src"));
    if (existing) video.replaceWith(existing);
  }
  decorate();
}

let localController;
async function localRender(job, snapshot) {
  localBusy = true;
  localController = new AbortController();
  try {
    job.status = "rendering";
    drawExport();
    const blob = await renderStudioVideo(snapshot, (id) => assets[id], {
      signal: localController.signal,
      onProgress: ({ frame, totalFrames }) => {
        job.progress = Math.min(1, frame / Math.max(1, totalFrames));
        const card = document.querySelector(
          `[data-job-card="${job.requestId}"] progress`,
        );
        if (card) card.value = job.progress;
      },
    });
    job.sizeBytes = blob.size;
    job.downloadUrl = URL.createObjectURL(blob);
    job.status = "complete";
    job.progress = 1;
  } catch (error) {
    job.status = localController.signal.aborted ? "aborted" : "failed";
    job.error = job.status === "failed" ? error.message : null;
  } finally {
    localBusy = false;
    localController = null;
    drawExport();
  }
}

async function sendCloud(job, retry = false) {
  const hasJob = retry && job.id && job.status === "failed";
  job.error = null;
  job.status = "submitting";
  persist();
  drawExport();
  try {
    const res = await fetch(
      hasJob ? `/api/renders/${job.id}/retry` : "/api/renders",
      hasJob
        ? { method: "POST" }
        : {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(job.payload),
          },
    );
    const result = await res.json();
    if (!res.ok) {
      job.status = res.status >= 500 ? "uncertain" : "failed";
      job.error = result.error || "The render service rejected the job.";
    } else {
      Object.assign(job, result);
      delete job.payload;
    }
  } catch (error) {
    job.status = "uncertain";
    job.error =
      "The request was interrupted. Retry to recover the same render.";
  }
  persist();
  drawExport();
  monitorCloud();
}

function upsertCloud(record) {
  let job = jobs.find(
    (item) => item.id === record.id || item.submissionId === record.id,
  );
  if (!job) {
    job = { requestId: record.id, mode: "cloud" };
    jobs.unshift(job);
  }
  Object.assign(job, record);
  delete job.payload;
  return job;
}

let queryingJobs = false;
async function syncJobs() {
  if (guest) return;
  if (!cloudEnabled || queryingJobs) return;
  queryingJobs = true;
  try {
    const id = project.id;
    const response = await fetch(
      `/api/renders?projectId=${encodeURIComponent(id)}&limit=35`,
      {
        signal: AbortSignal.timeout(7000),
      },
    );
    if (!response.ok || id !== project.id) return;
    const { jobs: records } = await response.json();
    const before = JSON.stringify(jobs.filter((job) => job.mode === "cloud"));
    for (const record of records) upsertCloud(record);
    if (JSON.stringify(jobs.filter((job) => job.mode === "cloud")) !== before) {
      persist();
      drawExport();
    }
  } catch {
    // The durable worker continues when this client is offline.
  } finally {
    queryingJobs = false;
  }
}

function monitorCloud() {
  if (!cloudEnabled || cloudTimer) return;
  cloudTimer = setTimeout(async () => {
    await syncJobs();
    cloudTimer = null;
    monitorCloud();
  }, 1750);
}

async function cancelQueued(id) {
  try {
    const record = await jsonRequest(`/api/renders/${id}/cancel`, {});
    upsertCloud(record);
    persist();
    drawExport();
  } catch (error) {
    toast(error.message);
    await syncJobs();
  }
}

async function clientSubmissionId(text) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

async function startExport() {
  if (acceptingBatch || (exportMode === "local" && localBusy)) return;
  const mode = exportMode;
  const choices = mode === "cloud" ? [...batchFormats] : [exportFormat];
  if (!choices.length) return;
  const frozen = structuredClone(project);
  const snapshotAssets = Object.fromEntries(
    [
      ...new Set([
        frozen.audio.assetId,
        ...frozen.shots.map((shot) => shot.assetId),
      ]),
    ].map((id) => [id, { src: assets[id].src, kind: assets[id].kind }]),
  );
  acceptingBatch = mode === "cloud";
  drawExport();
  try {
    await Promise.all(
      choices.map(async (format) => {
        const snapshot = { ...frozen, format };
        const requestId = crypto.randomUUID();
        const { width, height } = formats[format];
        const job = {
          requestId,
          projectId: snapshot.id,
          title: snapshot.title,
          mode,
          format,
          width,
          height,
          durationMs: snapshot.range.endMs - snapshot.range.startMs,
          status: "preparing",
          progress: 0,
        };
        if (mode === "cloud") {
          job.submissionId = await clientSubmissionId(requestId);
          job.payload = {
            project: snapshot,
            assets: snapshotAssets,
            requestId,
          };
        }
        jobs.unshift(job);
        if (mode === "cloud") await sendCloud(job);
        else await localRender(job, snapshot);
      }),
    );
  } catch (error) {
    toast(error.message);
  } finally {
    acceptingBatch = false;
    drawExport();
  }
}

const viewerActions = new Set([
  "play",
  "skip-start",
  "skip-end",
  "loop",
  "mute",
  "toggle-theme",
  "toggle-mix-bar",
  "toggle-overlays",
  "copy-link",
  "expand",
  "watch-audio",
  "detach-watch",
  "follow-watch",
  "share",
  "close-share",
  "zoom-in",
  "zoom-out",
  "zoom-fit",
]);
const accountActions = new Set([
  "import",
  "browse-media",
  "create-room",
  "copy-invite",
  "leave-room",
  "apply-assistant",
  "preview-proposal",
  "dismiss-assistant",
  "toggle-assistant-scope",
  "ask-project",
  "ask-selection",
  "generate-scene-take",
  "generate-timeline-clip",
  "transcribe-track",
  "sync-lyrics-timing",
  "apply-transcript",
  "append-transcript",
  "dismiss-transcript",
  "duplicate-project",
  "start-scratch-project",
  "create-project",
  "export",
  "jobs",
  "start-export",
  "cancel-local",
]);

function dispatchAction(action) {
  if (
    (readOnly && !viewerActions.has(action)) ||
    (guest && accountActions.has(action))
  )
    return;
  switch (action) {
    case "play":
      void togglePlay();
      break;
    case "skip-start":
      seek(0);
      break;
    case "skip-end":
      seek(Math.max(0, duration() - 34));
      break;
    case "loop": {
      if (watching()) break;
      loop = !loop;
      preview?.setLoop(loop);
      document
        .querySelector('[data-action="loop"]')
        ?.setAttribute("aria-pressed", loop);
      break;
    }
    case "mute": {
      previewMuted = !previewMuted;
      preview?.setMuted?.(previewMuted);
      const muteBtn = document.querySelector('[data-action="mute"]');
      if (muteBtn) {
        const label = previewMuted ? "Unmute preview" : "Mute preview";
        muteBtn.setAttribute("aria-pressed", previewMuted);
        muteBtn.setAttribute("aria-label", label);
        muteBtn.title = label;
        muteBtn.innerHTML = icon(previewMuted ? "volume-x" : "volume-2");
        decorate();
      }
      break;
    }
    case "toggle-theme": {
      workspaceTheme = workspaceTheme === "teal" ? "violet" : "teal";
      document.documentElement.dataset.workspaceTheme = workspaceTheme;
      persist();
      if (view === "studio") {
        drawProjectBar();
        decorate();
      } else {
        renderView();
      }
      drawShare();
      break;
    }
    case "copy-link": {
      syncUrl();
      const shareHref = location.href;
      if (navigator.clipboard?.writeText) {
        void navigator.clipboard
          .writeText(shareHref)
          .then(
            () => toast("Link copied to clipboard."),
            () => toast(shareHref),
          );
      } else {
        toast(shareHref);
      }
      break;
    }
    case "duplicate-project":
      duplicateCurrentProject(project);
      break;
    case "toggle-mix-bar":
      mixBarOpen = !mixBarOpen;
      persist();
      drawTimeline();
      break;
    case "toggle-overlays": {
      const titleLayer = readLayer(project, "title");
      const waveLayer = readLayer(project, "waveform");
      const currentlyShown =
        overlaysOpen === null
          ? Boolean(
              titleLayer?.enabled ||
                waveLayer?.enabled ||
                selection.kind === "overlay",
            )
          : Boolean(overlaysOpen);
      overlaysOpen = !currentlyShown;
      drawTimeline();
      break;
    }
    case "clear-timeline-target":
      delete assistantFor().timelineClipStartMs;
      persist();
      refreshAssistant();
      break;
    case "save-room-name": {
      const nameInput = document.querySelector('#share-dialog [data-field="room-name"]');
      if (nameInput) {
        localName = nameInput.value.trim().slice(0, 30);
        room?.setName?.(localName);
        persist();
        toast(localName ? `Signed in room as ${localName}.` : "Using default room name.");
      }
      break;
    }
    case "start-watch":
      void enableWatchAudio();
      void watchCommand("start", timeMs);
      break;
    case "end-watch":
      void watchCommand("end");
      break;
    case "watch-audio":
      void enableWatchAudio();
      break;
    case "detach-watch":
      watchDetached = true;
      pauseWatch();
      drawWatch();
      break;
    case "follow-watch":
      watchDetached = false;
      void applyWatch();
      drawWatch();
      break;
    case "expand": {
      const frame = document.querySelector("#preview-frame");
      if (document.fullscreenElement) void document.exitFullscreen();
      else
        void frame
          .requestFullscreen?.()
          .catch(() => toast("Full-screen preview is unavailable."));
      break;
    }
    case "import":
      openPicker("library", view === "create" ? "audio" : "visual");
      break;
    case "browse-media":
      document.querySelector("#media-input")?.click();
      break;
    case "close-picker":
      document.querySelector("#picker-dialog").close();
      break;
    case "pick-master":
      openPicker("master");
      break;
    case "share":
      confirmRevokeRole = null;
      document.querySelector("#share-dialog").showModal();
      drawShare();
      syncUrl();
      void requestGuestLinks();
      break;
    case "close-share":
      confirmRevokeRole = null;
      document.querySelector("#share-dialog").close();
      break;
    case "create-room":
      void startRoom();
      break;
    case "copy-invite":
      copySelection();
      break;
    case "retry-guest-links":
      void requestGuestLinks();
      break;
    case "leave-room":
      delete roomMap[project.id];
      disconnectRoom();
      persist();
      document.querySelector("#share-dialog").close();
      if (view === "studio") drawEditor();
      toast("Room closed in this browser.");
      break;
    case "apply-assistant":
      applyProposal();
      break;
    case "preview-proposal":
      applyProposal(true);
      break;
    case "clear-audition":
      clearAudition();
      refreshAssistant();
      break;
    case "dismiss-assistant":
      assistantFor().proposal = null;
      assistantFor().error = null;
      clearAudition();
      persist();
      refreshAssistant();
      break;
    case "toggle-assistant-scope":
      assistantFor().wholeProject = !assistantFor().wholeProject;
      persist();
      refreshAssistant();
      break;
    case "ask-project":
    case "ask-selection":
      inspectorTab = "assistant";
      assistantFor().wholeProject = action === "ask-project";
      assistantFor().mode = "edit";
      delete assistantFor().timelineClipStartMs;
      if (audition) clearAudition();
      refreshAssistant();
      syncUrl();
      document.querySelector('[data-assistant-draft="edit"]')?.focus();
      break;
    case "generate-scene-take":
    case "generate-timeline-clip": {
      const state = assistantFor();
      if (action === "generate-timeline-clip") {
        if (!assistantConfig.videoEnabled) break;
        state.timelineClipStartMs = project.range.startMs + Math.round(timeMs);
        const canAppend = timelineAppendCapacity(project) > 0;
        const atEnd = timeMs >= duration() - 250;
        const singleShotAtStart = project.shots.length === 1 && timeMs === 0;
        state.timelinePlacement =
          canAppend && (atEnd || singleShotAtStart) ? "append" : "playhead";
      } else {
        delete state.timelineClipStartMs;
      }
      state.wholeProject = false;
      state.mode = "video";
      inspectorTab = "assistant";
      if (audition) clearAudition();
      persist();
      refreshAssistant();
      syncUrl();
      document.querySelector('[data-assistant-draft="video"]')?.focus();
      break;
    }
    case "transcribe-track":
      void transcribeTrack();
      break;
    case "sync-lyrics-timing":
      void syncLyricsTiming();
      break;
    case "apply-transcript":
      applyTranscript(false);
      break;
    case "append-transcript":
      applyTranscript(true);
      break;
    case "dismiss-transcript":
      transcriptionDrafts.delete(transcriptionKey());
      refreshTranscription(transcriptionKey());
      break;
    case "reset-layer": {
      const next = updateLayer(project, selection.id, {
        x: null,
        y: null,
        position: null,
        scale: null,
        color: null,
        enabled: null,
      });
      if (next !== project) setProject(next);
      break;
    }
    case "undo": {
      if (roomId) {
        room?.undo?.();
        break;
      }
      if (!history.past.length) break;
      history.future.push(project);
      setProject(history.past.pop(), false);
      break;
    }
    case "redo": {
      if (roomId) {
        room?.redo?.();
        break;
      }
      if (!history.future.length) break;
      history.past.push(project);
      setProject(history.future.pop(), false);
      break;
    }
    case "split": {
      const at = project.range.startMs + Math.round(timeMs);
      const shot = project.shots.find(
        (shot) => at >= shot.startMs && at < shot.endMs,
      );
      if (shot && at - shot.startMs >= 250 && shot.endMs - at >= 250) {
        setProject(splitShot(project, shot.id, at));
      } else toast("Move the playhead inside a scene to split it.");
      break;
    }
    case "zoom-in":
      setTimelineZoom(timelineZoom * 2);
      break;
    case "zoom-out":
      setTimelineZoom(timelineZoom / 2);
      break;
    case "zoom-fit":
      setTimelineZoom(1);
      break;
    case "add-shot":
      openPicker("append");
      break;
    case "duplicate-shot": {
      const targetId = selectedShotId();
      const existingIds = new Set(project.shots.map((s) => s.id));
      const next = duplicateShot(project, targetId);
      if (next === project) {
        toast("Select a longer scene or range to duplicate.");
        break;
      }
      const copy = next.shots.find((s) => !existingIds.has(s.id));
      if (copy) {
        selection = { kind: "scene", id: copy.id };
        if (inspectorTab !== "assistant") inspectorTab = "properties";
      }
      setProject(next);
      break;
    }
    case "remove-shot":
      setProject(removeShot(project, selectedShotId(), assets));
      break;
    case "shot-earlier":
      setProject(moveShot(project, selectedShotId(), -1));
      break;
    case "shot-later":
      setProject(moveShot(project, selectedShotId(), 1));
      break;
    case "add-cue":
      addCue();
      break;
    case "remove-cue": {
      const index = selectedCueIndex();
      const layers = { ...project.layers };
      delete layers[selection.id];
      const next = {
        ...project,
        lyrics: project.lyrics.filter((_, i) => i !== index),
      };
      if (Object.keys(layers).length) next.layers = layers;
      else delete next.layers;
      setProject(next);
      break;
    }
    case "start-scratch-project":
      if (!scratch.pending && scratch.track && scratch.artwork) {
        const next = createGeneratedProject(scratch);
        Object.assign(scratch, {
          title: "",
          artworkPrompt: "",
          videoPrompt: "",
          musicPrompt: "",
          track: null,
          artwork: null,
          error: null,
        });
        chooseProject(next);
      }
      break;
    case "create-project": {
      const track = tracks.find((t) => t.id === draft.trackId) ?? tracks[0];
      const next = applyTreatment(
        createProject(track, draft.template),
        draft.direction,
        draft.template,
      );
      draft.direction = "";
      chooseProject(next);
      break;
    }
    case "export":
      openJobs();
      break;
    case "jobs":
      openJobs(true);
      break;
    case "close-export":
      document.querySelector("#export-dialog").close();
      break;
    case "start-export":
      void startExport();
      break;
    case "cancel-local":
      localController?.abort();
      break;
  }
}

function buttonSelector(el) {
  for (const attr of [
    "data-action",
    "data-inspector-tab",
    "data-media-tab",
    "data-assistant-mode",
    "data-shot",
    "data-cue",
    "data-visual",
    "data-insert-visual",
    "data-append-visual",
    "data-track",
    "data-new-track",
    "data-project",
    "data-duplicate-project",
    "data-delete-project",
    "data-preview-take",
    "data-use-take",
    "data-transcript-seek",
    "data-nav",
  ]) {
    if (el.hasAttribute(attr)) {
      return `button[${attr}="${CSS.escape(el.getAttribute(attr))}"]`;
    }
  }
  return null;
}

document.addEventListener(
  "pointerdown",
  (event) => {
    pendingButtonPress = null;
    if (event.button !== 0 || !event.isPrimary) return;
    const active = document.activeElement;
    if (!active || !/^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName)) return;
    const btn = event.target.closest("button:not(:disabled)");
    if (
      !btn ||
      btn.matches(
        "[data-cut],[data-cue-edge],[data-overlay-edge],[data-mix],[data-canvas-move],[data-canvas-resize]",
      )
    ) {
      return;
    }
    const selector = buttonSelector(btn);
    if (selector) {
      pendingButtonPress = {
        button: btn,
        selector,
        x: event.clientX,
        y: event.clientY,
        rebuilt: false,
      };
    }
  },
  true,
);

app.addEventListener("click", (event) => {
  pendingButtonPress = null;
  for (const openMenu of app.querySelectorAll("details.project-switcher[open]")) {
    if (
      !openMenu.contains(event.target) ||
      event.target.closest(".project-switcher-menu button")
    ) {
      openMenu.open = false;
    }
  }
  if (event.target.tagName === "DIALOG") {
    const rect = event.target.getBoundingClientRect();
    const inside =
      event.clientX >= rect.left &&
      event.clientX <= rect.right &&
      event.clientY >= rect.top &&
      event.clientY <= rect.bottom;
    if (!inside) {
      confirmRevokeRole = null;
      event.target.close();
      return;
    }
  }
  if (
    suppressCanvasClick &&
    event.detail &&
    event.target.closest("#canvas-selection")
  ) {
    suppressCanvasClick = false;
    return;
  }
  if (
    suppressTimelineClick &&
    event.detail &&
    event.target.closest("#timeline-panel")
  ) {
    suppressTimelineClick = false;
    return;
  }
  const el = event.target.closest("button");
  if (!el) return;
  const d = el.dataset;
  if (d.createGuestLink)
    return void requestGuestLinks("POST", d.createGuestLink);
  if (d.promptRevokeGuest) {
    confirmRevokeRole = d.promptRevokeGuest;
    drawShare();
    return;
  }
  if (d.cancelRevokeGuest) {
    confirmRevokeRole = null;
    drawShare();
    return;
  }
  if (d.revokeGuestLink) {
    confirmRevokeRole = null;
    return void requestGuestLinks("DELETE", d.revokeGuestLink);
  }
  if (d.copyGuestLink && guestSharing) return copySelection(d.copyGuestLink);
  if (d.transcriptSeek !== undefined) {
    return seek(Number(d.transcriptSeek));
  }
  if (d.insertVisual) return useVisual(d.insertVisual, "insert");
  if (d.appendVisual) return useVisual(d.appendVisual, "append");
  if (d.duplicateProject) {
    const src = projects.find((p) => p.id === d.duplicateProject);
    if (src) duplicateCurrentProject(src);
    return;
  }
  if (d.deleteProject) return deleteSavedProject(d.deleteProject);
  if (d.action) return dispatchAction(d.action);
  if (d.nav) return navigate(d.nav);
  if (d.createMode) {
    createMode = d.createMode;
    renderView();
    syncUrl({ push: true });
    return;
  }
  if (d.scratchVisual) {
    scratch.visualMode = d.scratchVisual;
    return renderView();
  }
  if (d.project) return chooseProject(projects.find((p) => p.id === d.project));
  if (d.newTrack) {
    const track = tracks.find((t) => t.id === d.newTrack);
    return track ? chooseProject(createProject(track)) : undefined;
  }
  if (d.track) {
    const track = tracks.find((t) => t.id === d.track);
    if (!track) return;
    if (track.id === project.trackId) {
      return selectObject("master", undefined, { locate: false, properties: true });
    }
    return applyTrack(track);
  }
  if (d.mediaTab) {
    mediaTab = d.mediaTab;
    assetUse = "replace";
    drawPanels();
    decorate();
    syncUrl();
    return;
  }
  if (d.visual) {
    return useVisual(
      d.visual,
      selection.kind === "scene" ? "replace" : "append",
    );
  }
  if (d.inspectorTab) {
    if (guest && d.inspectorTab === "assistant") return;
    inspectorTab = d.inspectorTab;
    if (inspectorTab === "assistant") void syncGenerations();
    drawPanels();
    decorate();
    syncUrl();
    return;
  }
  if (d.selectKind) {
    if (d.selectKind === "scene") delete assistantFor().timelineClipStartMs;
    return selectObject(d.selectKind, d.selectId || undefined, {
      locate: false,
      properties: Boolean(
        el.closest(".layer-stack, .overlay-quick-row, .inspector-breadcrumb"),
      ),
    });
  }
  if (d.pickerKind) {
    picker.kind = d.pickerKind;
    drawPicker();
    return;
  }
  if (d.pickerAsset) return placePickerAsset(d.pickerAsset, "visual");
  if (d.pickerTrack) return placePickerAsset(d.pickerTrack, "audio");
  if (d.assistantMode) {
    const state = assistantFor();
    if (state.mode !== d.assistantMode) delete state.timelineClipStartMs;
    state.mode = d.assistantMode;
    if (audition) clearAudition();
    persist();
    refreshAssistant();
    syncUrl();
    return;
  }
  if (d.assistantSuggest) {
    assistantFor().drafts.edit = d.assistantSuggest;
    persist();
    return refreshAssistant();
  }
  if (d.projectSuggest) {
    const state = assistantFor();
    state.wholeProject = true;
    state.drafts.edit = d.projectSuggest;
    persist();
    return refreshAssistant();
  }
  if (d.previewTake) return void selectTake(d.previewTake, true);
  if (d.useTake) return void selectTake(d.useTake, false);
  if (d.openGeneration) {
    const job = generationJobs.get(d.openGeneration);
    if (!job) return;
    document.querySelector("#export-dialog")?.close();
    assistantFor().mode = job.kind;
    inspectorTab = "assistant";
    if (view !== "studio") navigate("studio");
    refreshAssistant();
    document
      .querySelector(`[data-generation-job="${CSS.escape(job.id)}"]`)
      ?.scrollIntoView({ block: "nearest" });
    return;
  }
  if (d.retryGeneration) return void retryGeneration(d.retryGeneration);
  if (d.checkGeneration) {
    const request = generationSubmissions.get(d.checkGeneration);
    if (request && !request.submitting) void sendGeneration(request);
    return;
  }
  if (d.cancelCloud) return void cancelQueued(d.cancelCloud);
  if (d.look)
    return setProject({
      ...project,
      look: { ...project.look, [d.look]: d.value },
    });
  if (d.draftStyle) {
    draft.template = d.draftStyle;
    return renderView();
  }
  if (d.shot) {
    delete assistantFor().timelineClipStartMs;
    const isDouble = isDoubleTimelineClick(`scene:${d.shot}`, event);
    selectObject("scene", d.shot, { locate: false });
    if (isDouble) seek(Math.max(0, selected().startMs));
    return;
  }
  if (d.cue !== undefined) {
    const index = Number(d.cue);
    const onTimeline = Boolean(el.closest(".lyrics-track"));
    const isDouble =
      onTimeline && isDoubleTimelineClick(`lyric:${index}`, event);
    selectObject("lyric", lyricLayerId(project.lyrics[index], index), {
      locate: false,
      properties: Boolean(el.closest(".cue-inspect-btn, .caption-toolbar")),
    });
    if (isDouble) seek(Math.max(0, selected().startMs));
    return;
  }
  if (d.overlayId) {
    const isDouble = isDoubleTimelineClick(`overlay:${d.overlayId}`, event);
    selectObject("overlay", d.overlayId, { locate: false });
    if (isDouble) seek(Math.max(0, selected().startMs));
    return;
  }
  if (d.section !== undefined) {
    const section = currentTrack().sections[Number(d.section)];
    const endMs = Math.min(
      currentTrack().durationMs,
      section.endMs ?? section.startMs + 12000,
    );
    return rangeWith({
      startMs: section.startMs,
      endMs: Math.max(section.startMs + 1000, endMs),
    });
  }
  if (d.retry) {
    const job = jobs.find((j) => j.requestId === d.retry);
    if (job?.payload || job?.id) void sendCloud(job, true);
    return;
  }
  if (d.mix === "move" && el.matches(".audio")) {
    const rect = el.getBoundingClientRect();
    selectObject("master");
    if (event.detail) seek(ratioAt(event.clientX, rect) * duration());
  }
});

let lastTimelineClick = { key: "", at: 0 };
function isDoubleTimelineClick(key, event) {
  if (!event.detail) return false;
  const now = performance.now();
  const isDouble =
    event.detail >= 2 ||
    (lastTimelineClick.key === key && now - lastTimelineClick.at < 380);
  lastTimelineClick = isDouble ? { key: "", at: 0 } : { key, at: now };
  return isDouble;
}

app.addEventListener("dblclick", (event) => {
  if (view !== "studio") return;
  const el = event.target.closest(
    "#timeline-panel [data-shot], .lyrics-track [data-cue], #timeline-panel [data-overlay-id]",
  );
  if (!el) return;
  const d = el.dataset;
  let target = null;
  if (d.shot) target = readSelection(project, { kind: "scene", id: d.shot });
  else if (d.cue !== undefined) {
    const idx = Number(d.cue);
    if (project.lyrics[idx]) {
      target = readSelection(project, {
        kind: "lyric",
        id: lyricLayerId(project.lyrics[idx], idx),
      });
    }
  } else if (d.overlayId) {
    target = readSelection(project, { kind: "overlay", id: d.overlayId });
  }
  if (target && Number.isFinite(target.startMs)) {
    seek(Math.max(0, target.startMs));
  }
});

app.addEventListener("input", (event) => {
  const element = event.target;
  if (element.dataset.scratchField)
    scratch[element.dataset.scratchField] = element.value;
  if (element.dataset.field === "create-direction")
    draft.direction = element.value;
  if (element.matches("[data-picker-search]")) {
    picker.search = element.value;
    drawPicker();
  }
  if (element.dataset.transcriptLine !== undefined) {
    const draft = currentTranscription();
    const idx = Number(element.dataset.transcriptLine);
    if (draft?.cues?.[idx]) {
      const cue = draft.cues[idx];
      const preserved = updateCueWords(cue, element.value);
      const nextCue = { ...cue, text: element.value };
      if (preserved) nextCue.words = preserved;
      else delete nextCue.words;
      draft.cues[idx] = nextCue;
    }
  }
  if (element.dataset.assistantDraft) {
    assistantFor().drafts[element.dataset.assistantDraft] = element.value;
    persist();
  }
  if (element.dataset.generationOption) {
    const state = assistantFor();
    const options = (state.generationOptions ??= {});
    const mode = element.closest("[data-assistant-form]").dataset.assistantForm;
    (options[mode] ??= {})[element.dataset.generationOption] = element.value;
    persist();
  }
  if ("timelinePlacement" in element.dataset && inspectorTab === "assistant") {
    assistantFor().timelinePlacement = element.value;
    persist();
    refreshAssistant();
  }
});

app.addEventListener("submit", (event) => {
  if (guest) {
    event.preventDefault();
    return;
  }
  const media = event.target.dataset.scratchMedia;
  if (media) {
    event.preventDefault();
    void generateScratchMedia(media);
    return;
  }
  const mode = event.target.dataset.assistantForm;
  if (!mode) return;
  event.preventDefault();
  void askAssistant(mode, event.target);
});

app.addEventListener("focusout", () => {
  if (!pendingRemoteDraw) return;
  setTimeout(() => {
    if (view !== "studio" || !pendingRemoteDraw || editingInput()) return;
    pendingRemoteDraw = false;
    drawEditor();
  }, 0);
});

app.addEventListener("change", (event) => {
  const el = event.target;
  const field = el.dataset.field;
  const value = el.value;
  if (readOnly && field !== "workspace-theme" && field !== "room-name") return;
  if (el.dataset.layerField) {
    if (value !== "" || el.dataset.layerField === "position")
      changeLayerField(el.dataset.layerField, value, el.checked);
    return;
  }
  if (el.dataset.cueInline !== undefined) {
    const cueIdx = Number(el.dataset.cueInline);
    const existing = project.lyrics[cueIdx];
    if (!existing) return;
    if (!value.trim()) {
      el.value = existing.text ?? "";
      return;
    }
    const nextText = value.trim();
    if (nextText === existing.text) return;
    const preserved = updateCueWords(existing, nextText);
    const updatedCue = { ...existing, text: nextText };
    if (preserved) updatedCue.words = preserved;
    else delete updatedCue.words;
    setProject({
      ...project,
      lyrics: project.lyrics.map((c, i) => (i === cueIdx ? updatedCue : c)),
    });
    return;
  }
  if (el.id === "media-input") {
    const files = Array.from(el.files);
    el.value = "";
    return void importFiles(files);
  }
  if (el.dataset.queueFormat) {
    if (el.checked) batchFormats.add(el.dataset.queueFormat);
    else batchFormats.delete(el.dataset.queueFormat);
    return drawExport();
  }
  switch (field) {
    case "workspace-theme":
      workspaceTheme = value === "teal" ? "teal" : "violet";
      document.documentElement.dataset.workspaceTheme = workspaceTheme;
      persist();
      if (view === "studio") drawEditor();
      break;
    case "room-name":
      localName = value.trim().slice(0, 30);
      room?.setName?.(localName);
      persist();
      break;
    case "shot-name":
      if (value.trim()) updateShot({ name: value.trim().slice(0, 80) });
      else el.value = selected().name ?? "Scene";
      break;
    case "project-title":
      if (value.trim() && value.trim() !== project.title)
        setProject({ ...project, title: value.trim() });
      else el.value = project.title;
      break;
    case "format":
      setProject({ ...project, format: value });
      break;
    case "template":
      setProject({ ...project, look: { ...project.look, template: value } });
      break;
    case "lyricPosition":
      setProject({
        ...project,
        look: { ...project.look, lyricPosition: value },
      });
      break;
    case "show-title":
      setProject({ ...project, look: { ...project.look, title: el.checked } });
      break;
    case "show-waveform":
      setProject({
        ...project,
        look: { ...project.look, overlay: el.checked, waveform: el.checked },
      });
      break;
    case "shot-asset":
      useVisual(value);
      break;
    case "shot-motion":
      updateShot({ motion: value });
      break;
    case "shot-source": {
      const shot = project.shots.find((scene) => scene.id === selectedShotId());
      const source = shot && assets[shot.assetId];
      const ms = Math.round(Number(value) * 1000);
      if (source?.kind === "video" && Number.isFinite(ms)) {
        const latest = source.durationMs
          ? Math.max(0, source.durationMs - (shot.endMs - shot.startMs))
          : Math.max(ms, 0);
        updateShot({ sourceStartMs: clamp(ms, 0, latest) });
      }
      break;
    }
    case "cue-text":
      if (value.trim()) setCue({ text: value.trim() });
      else el.value = selected().object?.text ?? "";
      break;
    case "cue-start":
      if (value)
        setCue({
          startMs: project.range.startMs + Math.round(Number(value) * 1000),
        });
      break;
    case "cue-end":
      if (value)
        setCue({
          endMs: project.range.startMs + Math.round(Number(value) * 1000),
        });
      break;
    case "range-start":
      if (value) rangeWith({ startMs: Number(value) * 1000 });
      break;
    case "range-end":
      if (value) rangeWith({ endMs: Number(value) * 1000 });
      break;
    case "create-track":
      draft.trackId = value;
      renderView();
      break;
    case "export-format":
      exportFormat = value;
      break;
    case "export-mode":
      exportMode = value;
      drawExport();
      break;
  }
});

function resolveSceneDrop(trackEl, clientX, altKey = false) {
  const rect = trackEl.getBoundingClientRect();
  if (!(rect.width > 0) || !project.shots.length) {
    return { mode: "append", pct: 100, edge: "end", label: "+ Append clip" };
  }
  const relX = clamp(clientX - rect.left, 0, rect.width);
  const startMs = project.range.startMs;
  const totalMs = Math.max(250, duration());
  const pxAt = (ms) => clamp((ms - startMs) / totalMs, 0, 1) * rect.width;
  const pctAt = (ms) => clamp((ms - startMs) / totalMs, 0, 1) * 100;
  const shots = project.shots;
  const lastShot = shots.at(-1);
  const lastEndPx = pxAt(lastShot.endMs);
  const lastWidthPx = Math.max(1, lastEndPx - pxAt(lastShot.startMs));
  const appendZonePx = Math.min(26, lastWidthPx * 0.36);

  if (!altKey && (relX >= rect.width - appendZonePx || relX >= lastEndPx + 6)) {
    const endPct = pctAt(lastShot.endMs);
    return {
      mode: "append",
      pct: Math.min(100, endPct),
      edge: endPct >= 98.5 ? "end" : "",
      label: "+ Append clip",
    };
  }

  const seams = shots.map((shot, idx) => ({
    seamIndex: idx,
    ms: shot.startMs,
    px: pxAt(shot.startMs),
    pct: pctAt(shot.startMs),
  }));
  seams.push({
    seamIndex: shots.length,
    ms: lastShot.endMs,
    px: lastEndPx,
    pct: pctAt(lastShot.endMs),
  });

  if (altKey) {
    const nearest = seams.reduce((best, cand) =>
      Math.abs(cand.px - relX) < Math.abs(best.px - relX) ? cand : best,
    );
    if (nearest.seamIndex >= shots.length) {
      return {
        mode: "append",
        pct: Math.min(100, nearest.pct),
        edge: nearest.pct >= 98.5 ? "end" : "",
        label: "+ Append clip",
      };
    }
    return {
      mode: "seam",
      seamIndex: nearest.seamIndex,
      pct: nearest.pct,
      edge: nearest.seamIndex === 0 ? "start" : "",
      label: `+ Insert · ${formatTime(nearest.ms - startMs)}`,
    };
  }

  const hoveredIndex = shots.findIndex(
    (shot) => relX >= pxAt(shot.startMs) && relX <= pxAt(shot.endMs) + 0.5,
  );
  const shot = shots[hoveredIndex >= 0 ? hoveredIndex : shots.length - 1];
  const idx = hoveredIndex >= 0 ? hoveredIndex : shots.length - 1;
  const leftPx = pxAt(shot.startMs);
  const rightPx = pxAt(shot.endMs);
  const widthPx = Math.max(1, rightPx - leftPx);
  const seamBandPx = Math.min(20, widthPx * 0.32);

  if (relX - leftPx <= seamBandPx) {
    const pct = pctAt(shot.startMs);
    return {
      mode: "seam",
      seamIndex: idx,
      pct,
      edge: idx === 0 ? "start" : "",
      label: `+ Insert · ${formatTime(shot.startMs - startMs)}`,
    };
  }
  if (idx + 1 < shots.length && rightPx - relX <= seamBandPx) {
    const nextShot = shots[idx + 1];
    const pct = pctAt(nextShot.startMs);
    return {
      mode: "seam",
      seamIndex: idx + 1,
      pct,
      edge: "",
      label: `+ Insert · ${formatTime(nextShot.startMs - startMs)}`,
    };
  }

  return {
    mode: "replace",
    shotId: shot.id,
    label: `Replace "${shot.name}"`,
  };
}

function showSceneDropIndicator(dropInfo) {
  activeSceneDrop = dropInfo;
  for (const el of document.querySelectorAll("#scene-track .drop-replace-active")) {
    el.classList.remove("drop-replace-active");
  }
  const indicator = document.querySelector("#scene-drop-indicator");
  const badge = document.querySelector("#scene-drop-badge");
  const status = document.querySelector("#timeline-status");
  if (!dropInfo) {
    if (indicator) {
      indicator.hidden = true;
      delete indicator.dataset.edge;
    }
    return;
  }
  if (status && dropInfo.label) status.textContent = dropInfo.label;
  if (dropInfo.mode === "replace" && dropInfo.shotId) {
    if (indicator) indicator.hidden = true;
    document
      .querySelector(`#scene-track [data-shot="${CSS.escape(dropInfo.shotId)}"]`)
      ?.classList.add("drop-replace-active");
    return;
  }
  if (indicator && badge) {
    indicator.hidden = false;
    indicator.style.left = `${dropInfo.pct}%`;
    if (dropInfo.edge) indicator.dataset.edge = dropInfo.edge;
    else delete indicator.dataset.edge;
    badge.textContent = dropInfo.label;
  }
}

function clearDrop() {
  dropTarget?.classList.remove("drop-target-active");
  dropTarget = null;
  showSceneDropIndicator(null);
}

function getDestination(target) {
  const zone = target?.dataset.dropZone;
  if (zone === "master") return "master";
  if (zone === "preview") return "replace";
  if (zone === "scenes") {
    if (activeSceneDrop?.mode === "seam") return "seam";
    if (activeSceneDrop?.mode === "append") return "append";
    if (activeSceneDrop?.mode === "replace") return "replace";
    return target.matches("[data-shot]") ? "replace" : "append";
  }
  return "library";
}

function targetForDrop(element) {
  const sceneTrack = element.closest?.("#scene-track");
  if (sceneTrack) return sceneTrack;
  const shot = element.closest?.("[data-shot]");
  if (shot?.classList.contains("scene")) {
    shot.dataset.dropZone = "scenes";
    return shot;
  }
  return element.closest?.("[data-drop-zone]") ?? null;
}

app.addEventListener("dragstart", (event) => {
  if (readOnly) return;
  const target = event.target.closest("[data-draggable-asset]");
  if (!target || !event.dataTransfer) return;
  const assetId = target.dataset.draggableAsset;
  draggingMedia = true;
  draggedAssetKind = assets[assetId]?.kind ?? null;
  document.body.dataset.draggingMedia = "true";
  event.dataTransfer.setData(dragType, assetId);
  event.dataTransfer.effectAllowed = "copy";
});
app.addEventListener("dragover", (event) => {
  const media = event.dataTransfer;
  if (
    !media ||
    !Array.from(media.types).some(
      (type) => type === dragType || type === "Files",
    )
  )
    return;
  // Never let an unhandled media file navigate the app away from the project.
  event.preventDefault();
  if (readOnly || (guest && Array.from(media.types).includes("Files"))) return;
  media.dropEffect = "copy";
  const target = targetForDrop(event.target);
  if (target?.id === "scene-track" && draggedAssetKind !== "audio") {
    if (dropTarget !== target) {
      dropTarget?.classList.remove("drop-target-active");
      target.classList.add("drop-target-active");
      dropTarget = target;
    }
    showSceneDropIndicator(
      resolveSceneDrop(target, event.clientX, event.altKey),
    );
    return;
  }
  if (target === dropTarget) return;
  clearDrop();
  target?.classList.add("drop-target-active");
  dropTarget = target;
});
app.addEventListener("dragleave", (event) => {
  if (
    dropTarget &&
    (!(event.relatedTarget instanceof Node) ||
      !dropTarget.contains(event.relatedTarget))
  )
    clearDrop();
});
app.addEventListener("dragend", () => {
  draggingMedia = false;
  draggedAssetKind = null;
  delete document.body.dataset.draggingMedia;
  clearDrop();
  if (view === "studio" && pendingRemoteDraw && !editingInput()) {
    pendingRemoteDraw = false;
    drawEditor();
  }
});
document.addEventListener("dragover", (event) => {
  if (Array.from(event.dataTransfer?.types ?? []).includes("Files"))
    event.preventDefault();
});
document.addEventListener("drop", (event) => {
  const transfer = event.dataTransfer;
  if (!transfer) return;
  const id = transfer.getData(dragType);
  const files = Array.from(transfer.files);
  if (!id && !files.length) return;
  event.preventDefault();
  if (readOnly || (guest && (files.length || !guestAssets.has(id)))) return;
  draggingMedia = false;
  draggedAssetKind = null;
  delete document.body.dataset.draggingMedia;
  const target = targetForDrop(event.target) ?? dropTarget;
  const sceneDrop =
    target?.id === "scene-track"
      ? (activeSceneDrop ??
        resolveSceneDrop(target, event.clientX, event.altKey))
      : null;
  const destination = sceneDrop
    ? sceneDrop.mode === "seam"
      ? "seam"
      : sceneDrop.mode === "append"
        ? "append"
        : "replace"
    : getDestination(target);
  const seamIndex = sceneDrop?.seamIndex ?? null;
  const targetShotId =
    sceneDrop?.shotId ??
    target?.dataset.shot ??
    (target?.dataset.dropZone === "preview"
      ? activeScene(project, timeMs).id
      : null);
  clearDrop();
  if (destination === "replace" && targetShotId) {
    selection = { kind: "scene", id: targetShotId };
  }
  if (files.length) {
    return void importFiles(
      files,
      destination,
      targetShotId ?? selectedShotId(),
      seamIndex,
    );
  }
  const asset = assets[id];
  if (!asset || destination === "library") return;
  if (destination === "master") {
    const track = tracks.find((track) => track.audioAssetId === id);
    if (track) applyTrack(track);
    else toast("Drop an audio track onto Master.");
  } else if (asset.kind !== "audio") {
    useVisual(id, destination, seamIndex);
  } else if (target?.id === "scene-track") {
    const track = tracks.find((track) => track.audioAssetId === id);
    if (track) applyTrack(track);
    else toast("Drop an image or video onto Scenes, or audio onto Master.");
  } else {
    toast("Drop an image or video onto a scene.");
  }
});

const ratioAt = (x, rect) => clamp((x - rect.left) / rect.width, 0, 1);

function timelineControl(target) {
  const el = target.closest(
    ".ruler, [data-cut], [data-shot], [data-cue], [data-cue-edge], [data-mix], [data-overlay-id]",
  );
  if (!el?.closest("#timeline-panel")) return null;
  const track = el.closest(".timeline-track, #full-wave");
  const { cut, shot, cue, cueEdge, index, mix, overlayId, overlayEdge } =
    el.dataset;
  if (cut) return { kind: "cut", el, track, shotId: cut };
  if (shot) return { kind: "scene", el, track, shotId: shot };
  if (overlayId)
    return { kind: "overlay", el, track, overlayId, edge: overlayEdge };
  if (cue !== undefined || cueEdge) {
    const cueIndex = Number(cue ?? index);
    return {
      kind: "lyric",
      el,
      track,
      cueIndex,
      cueId: project.lyrics[cueIndex]?.id,
      edge: cueEdge ?? "move",
    };
  }
  if (mix)
    return {
      kind: "mix",
      el,
      track,
      edge: mix,
      trackMs: currentTrack().durationMs,
    };
  return { kind: "seek", el, track };
}

function editTimeline(base, control, delta, step) {
  if (!delta) return base;
  const { kind, shotId, edge, cueId, cueIndex, trackMs } = control;
  if (kind === "overlay")
    return layerTiming(base, control.overlayId, edge, delta);
  if (kind === "lyric") {
    const index = cueId
      ? base.lyrics.findIndex((cue) => cue.id === cueId)
      : cueIndex;
    return editCueTiming(base, index, edge, delta);
  }
  if (kind === "mix") {
    if (edge === "move") return slideMixRange(base, delta, trackMs);
    return trimMixRange(base, edge, delta, trackMs, assets);
  }
  const index = base.shots.findIndex((shot) => shot.id === shotId);
  if (index < 0) return base;
  const shot = base.shots[index];
  if (kind === "cut") return moveCut(base, shotId, shot.endMs + delta, assets);
  const center = (row) => (row.startMs + row.endMs) / 2;
  const at = center(shot) + delta;
  const insertion = base.shots.filter(
    (row) => row.id !== shotId && center(row) < at,
  ).length;
  return moveShot(base, shotId, step ?? insertion - index);
}

function selectTimelineEdit(control, next) {
  if (control.kind === "scene" || control.kind === "cut") {
    selection = { kind: "scene", id: control.shotId };
  } else if (control.kind === "lyric") {
    const index = control.cueId
      ? next.lyrics.findIndex((cue) => cue.id === control.cueId)
      : control.cueIndex;
    if (index >= 0)
      selection = {
        kind: "lyric",
        id: lyricLayerId(next.lyrics[index], index),
      };
  } else if (control.kind === "overlay")
    selection = { kind: "overlay", id: control.overlayId };
  else if (control.kind === "mix") selection = { kind: "master" };
  if (inspectorTab !== "assistant") inspectorTab = "properties";
}

function showTimelineEdit(interaction, next) {
  const { kind, trackMs, base, shotId, cueIndex, edge } = interaction;
  const status = document.querySelector("#timeline-status");
  const percent = (ms) =>
    100 *
    clamp(
      (ms - base.range.startMs) / (base.range.endMs - base.range.startMs),
      0,
      1,
    );
  const position = (el, start, end) => {
    el.style.left = `${percent(start)}%`;
    if (end !== undefined) el.style.width = `${percent(end) - percent(start)}%`;
  };
  if (kind === "mix") {
    const { startMs, endMs } = next.range;
    const overlay = document.querySelector(".range-overlay");
    if (overlay) {
      overlay.style.left = `${(100 * startMs) / trackMs}%`;
      overlay.style.width = `${(100 * (endMs - startMs)) / trackMs}%`;
    }
    if (interaction.el?.classList.contains("trim-handle")) {
      position(interaction.el, edge === "start" ? startMs : endMs);
    }
    status.textContent = `Mix excerpt ${formatTime(startMs)} – ${formatTime(endMs)}`;
  } else if (kind === "overlay") {
    const layer = readLayer(next, interaction.overlayId);
    const row = interaction.track;
    const start = base.range.startMs;
    position(
      row.querySelector(".overlay-segment"),
      start + layer.startMs,
      start + layer.endMs,
    );
    for (const handle of row.querySelectorAll(".trim-handle"))
      position(handle, start + layer[handle.dataset.overlayEdge + "Ms"]);
    status.textContent = `${layer.label} · ${formatTime(layer.startMs)} – ${formatTime(layer.endMs)}`;
  } else if (kind === "lyric") {
    const cue = next.lyrics[cueIndex];
    const row = interaction.track;
    position(
      row.querySelector(`[data-cue="${cueIndex}"]`),
      cue.startMs,
      cue.endMs,
    );
    for (const handle of row.querySelectorAll(
      `[data-index="${cueIndex}"][data-cue-edge]`,
    ))
      position(handle, cue[handle.dataset.cueEdge + "Ms"]);
    status.textContent = `Lyric ${edge === "move" ? "position" : edge} · ${formatTime(cue.startMs - base.range.startMs)} – ${formatTime(cue.endMs - base.range.startMs)}`;
  } else {
    const row = interaction.track;
    for (const shot of next.shots) {
      const id = CSS.escape(shot.id);
      position(
        row.querySelector(`[data-shot="${id}"]`),
        shot.startMs,
        shot.endMs,
      );
      const handle = row.querySelector(`[data-cut="${id}"]`);
      if (handle) {
        handle.hidden = shot === next.shots.at(-1);
        position(handle, shot.endMs);
      }
    }
    const index = next.shots.findIndex((shot) => shot.id === shotId);
    const shot = next.shots[index];
    const guide = row.querySelector(".timeline-guide");
    guide.hidden = false;
    position(guide, kind === "cut" ? shot.endMs : shot.startMs);
    status.textContent =
      kind === "cut"
        ? `Cut at ${formatTime(shot.endMs - base.range.startMs)}`
        : `Scene ${index + 1} of ${next.shots.length} · ${shot.name}`;
  }
}

function queueTimelineFrame(interaction, x) {
  interaction.x = x;
  const seekAtPointer = () =>
    ratioAt(interaction.x, interaction.track.getBoundingClientRect()) *
    duration();
  if (interaction.kind === "seek") updatePlayhead(seekAtPointer(), false);
  if (interaction.frame !== undefined) return;
  interaction.frame = requestAnimationFrame(() => {
    interaction.frame = undefined;
    if (drag !== interaction) return;
    const scroll =
      interaction.moved && timelineZoom > 1
        ? interaction.track.closest(".tracklist")
        : null;
    let scrolling = false;
    if (scroll) {
      const before = scroll.scrollLeft;
      const bounds = scroll.getBoundingClientRect();
      const edge = 32;
      const left =
        bounds.left + scroll.querySelector(".lane-label").offsetWidth;
      const distance =
        clamp(interaction.x - (bounds.right - edge), 0, edge) -
        clamp(left + edge - interaction.x, 0, edge);
      scroll.scrollLeft += Math.round(distance / 2);
      scrolling = scroll.scrollLeft !== before;
    }
    if (interaction.kind === "seek") {
      const target = seekAtPointer();
      if (scrolling) updatePlayhead(target, false);
      void preview?.seek(target, { settle: false }).catch(() => {});
    } else {
      const next = editTimeline(
        interaction.base,
        interaction,
        timelineDelta(interaction, interaction.x),
      );
      showTimelineEdit(interaction, next);
    }
    if (scrolling) queueTimelineFrame(interaction, interaction.x);
  });
}

app.addEventListener("pointerdown", (event) => {
  suppressTimelineClick = false;
  suppressCanvasClick = false;
  if (event.button !== 0 || !event.isPrimary || drag || canvasDrag) return;
  const canvasControl = event.target.closest(
    "[data-canvas-move], [data-canvas-resize]",
  );
  if (canvasControl && !readOnly && !watching() && !audition) {
    const target = canvasControl.closest("[data-canvas-layer]");
    const layer = readLayer(project, target.dataset.canvasLayer);
    const stage = document.querySelector("#preview-mount [data-studio-stage]");
    if (!layer || !stage) return;
    const rendered = stage.querySelector(
      `[data-studio-layers~="${CSS.escape(layer.id)}"]`,
    );
    const rect = document
      .querySelector("#canvas-selection")
      .getBoundingClientRect();
    canvasDrag = {
      base: project,
      target,
      layer,
      rect,
      control: canvasControl,
      rendered,
      inlineStyle: target.style.cssText,
      renderScale: rect.width / formats[project.format].width,
      mode: canvasControl.hasAttribute("data-canvas-resize")
        ? "resize"
        : "move",
      x: event.clientX,
      y: event.clientY,
      pointerId: event.pointerId,
    };
    canvasControl.setPointerCapture(event.pointerId);
    return;
  }
  const control = timelineControl(event.target);
  if (!control && !readOnly && event.target.closest("#full-wave")) {
    const wave = event.target.closest("#full-wave");
    const rect = wave.getBoundingClientRect();
    const length = duration();
    const clickedMs = ratioAt(event.clientX, rect) * currentTrack().durationMs;
    const startMs = clamp(
      Math.round(clickedMs - length / 2),
      0,
      Math.max(0, currentTrack().durationMs - length),
    );
    rangeWith({ startMs, endMs: startMs + length });
    return;
  }
  if (control?.kind === "seek" && watching() && !watchLeader()) {
    toast("Following review leader — click Back to editing to scrub locally.");
    return;
  }
  if (
    !control ||
    (readOnly && control.kind !== "seek")
  )
    return;
  const rect = control.track.getBoundingClientRect();
  const span = control.track.id === "full-wave" ? control.trackMs : duration();
  drag = {
    ...control,
    pointerId: event.pointerId,
    startX: event.clientX,
    originX: event.clientX - rect.left,
    scale: span / rect.width,
    beforeTime: timeMs,
    base: project,
  };
  control.el.setPointerCapture(event.pointerId);
  if (control.kind === "seek") {
    control.el.focus({ preventScroll: true });
    watchApplying += 1;
    preview?.pause();
    queueTimelineFrame(drag, event.clientX);
    event.preventDefault();
  }
});

function timelineDelta(interaction, x) {
  return Math.round(
    (x - interaction.track.getBoundingClientRect().left - interaction.originX) *
      interaction.scale,
  );
}

document.addEventListener("pointermove", (event) => {
  if (canvasDrag?.pointerId === event.pointerId) {
    if (
      !canvasDrag.moved &&
      Math.hypot(event.clientX - canvasDrag.x, event.clientY - canvasDrag.y) >=
        4
    ) {
      canvasDrag.moved = true;
      preview?.pause();
    }
    if (canvasDrag.moved)
      previewCanvasPatch(canvasDrag, canvasPatch(canvasDrag, event));
    return;
  }
  if (drag?.pointerId !== event.pointerId) return;
  if (!drag.moved && Math.abs(event.clientX - drag.startX) >= 4) {
    drag.moved = true;
    drag.el.classList.add("is-dragging");
    drag.el.closest(".timeline-panel").dataset.gesture = drag.kind;
  }
  if (drag.kind === "seek" || drag.moved)
    queueTimelineFrame(drag, event.clientX);
});

function finishTimeline(interaction, x) {
  drag = null;
  if (interaction.frame !== undefined) cancelAnimationFrame(interaction.frame);
  if (interaction.el.hasPointerCapture(interaction.pointerId))
    interaction.el.releasePointerCapture(interaction.pointerId);
  if (view !== "studio") return;
  interaction.el.classList.remove("is-dragging");
  const panel = interaction.el.closest(".timeline-panel");
  if (panel) delete panel.dataset.gesture;
  if (interaction.kind === "seek") {
    const target =
      x === undefined
        ? interaction.beforeTime
        : ratioAt(x, interaction.track.getBoundingClientRect()) * duration();
    if (pendingRemoteDraw) {
      pendingRemoteDraw = false;
      timeMs = target;
      drawEditor();
      if (!watching()) return;
    }
    if (watching()) {
      if (x !== undefined && watchLeader() && roomStatus === "connected")
        void watchCommand("seek", target);
      else void applyWatch();
      return;
    }
    updatePlayhead(target, false);
    seek(target);
    if (
      inspectorTab === "assistant" &&
      assistantFor().mode === "video" &&
      assistantFor().timelineClipStartMs != null
    ) {
      assistantFor().timelineClipStartMs =
        project.range.startMs + Math.round(target);
      refreshAssistant();
    }
    return;
  }
  if (interaction.moved) {
    suppressTimelineClick = x !== undefined;
    if (
      x !== undefined &&
      (interaction.kind !== "mix" ||
        interaction.base.trackId === project.trackId)
    ) {
      const next = editTimeline(
        project,
        interaction,
        timelineDelta(interaction, x),
      );
      if (next !== project) {
        selectTimelineEdit(interaction, next);
        setProject(next);
        return;
      }
    }
  }
  if (pendingRemoteDraw) {
    pendingRemoteDraw = false;
    drawEditor();
  } else if (interaction.moved) drawTimeline();
}

document.addEventListener("pointerup", (event) => {
  if (canvasDrag) return finishCanvas(event);
  if (drag?.pointerId === event.pointerId) {
    finishTimeline(drag, event.clientX);
    return;
  }
  if (pendingButtonPress?.rebuilt) {
    const press = pendingButtonPress;
    pendingButtonPress = null;
    if (Math.hypot(event.clientX - press.x, event.clientY - press.y) < 14) {
      const replacement = app.querySelector(press.selector);
      setTimeout(() => replacement?.click(), 0);
    }
  }
});

document.addEventListener("pointercancel", (event) => {
  if (canvasDrag) return finishCanvas(event);
  if (drag?.pointerId === event.pointerId) finishTimeline(drag);
});

document.addEventListener("lostpointercapture", (event) => {
  if (canvasDrag) return finishCanvas(event);
  if (drag?.pointerId === event.pointerId) finishTimeline(drag);
});

window.addEventListener("resize", () => {
  if (canvasDrag) finishCanvas();
  if (drag) finishTimeline(drag);
  if (view === "studio") {
    sizeTimeline();
    requestAnimationFrame(() => {
      if (view === "studio") drawCanvasSelection();
    });
  }
});
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && watching()) void applyWatch();
});

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && canvasDrag) {
    event.preventDefault();
    return finishCanvas();
  }
  if (event.key === "Escape" && drag) {
    event.preventDefault();
    return finishTimeline(drag);
  }
  if (
    event.key === "Enter" &&
    !event.shiftKey &&
    !event.isComposing &&
    event.target.matches?.('[data-assistant-draft="edit"]')
  ) {
    event.preventDefault();
    event.target.closest("form")?.requestSubmit();
    return;
  }
  if (
    event.key === "Enter" &&
    !event.isComposing &&
    event.target.matches?.('[data-field="room-name"]')
  ) {
    event.preventDefault();
    dispatchAction("save-room-name");
    return;
  }
  if (
    view !== "studio" ||
    Boolean(document.querySelector("dialog[open]")) ||
    /^(INPUT|TEXTAREA|SELECT)$/.test(event.target.tagName) ||
    event.target.isContentEditable
  )
    return;
  const canvasControl = event.target.closest(
    "[data-canvas-move], [data-canvas-resize]",
  );
  if (
    canvasControl &&
    ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)
  ) {
    event.preventDefault();
    const id = canvasControl.closest("[data-canvas-layer]").dataset.canvasLayer;
    const layer = readLayer(project, id);
    const step = event.shiftKey ? 0.05 : 0.01;
    const direction = ["ArrowLeft", "ArrowUp"].includes(event.key) ? -1 : 1;
    const key = canvasControl.hasAttribute("data-canvas-resize")
      ? "scale"
      : ["ArrowUp", "ArrowDown"].includes(event.key)
        ? "y"
        : "x";
    const next = updateLayer(project, id, {
      [key]: clamp(
        layer[key] + direction * step,
        key === "scale" ? 0.5 : 0,
        key === "scale" ? 2 : 1,
      ),
    });
    if (next !== project) {
      selection = { kind: layer.kind === "lyric" ? "lyric" : "overlay", id };
      if (inspectorTab !== "assistant") inspectorTab = "properties";
      setProject(next);
      const control =
        key === "scale" ? "data-canvas-resize" : "data-canvas-move";
      document
        .querySelector(`[data-canvas-layer="${CSS.escape(id)}"] [${control}]`)
        ?.focus({ preventScroll: true });
    }
    return;
  }
  if (
    (event.ctrlKey || event.metaKey) &&
    ["z", "y"].includes(event.key.toLowerCase())
  ) {
    event.preventDefault();
    return dispatchAction(
      event.shiftKey || event.key.toLowerCase() === "y" ? "redo" : "undo",
    );
  }
  const control = timelineControl(event.target);
  const step =
    event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0;
  const isTrimOrHandle =
    control &&
    control.kind !== "seek" &&
    (event.altKey ||
      event.target.matches?.(
        "[data-cut], [data-cue-edge], [data-overlay-edge], .range-handle, .trim-handle",
      ));
  if (!readOnly && isTrimOrHandle && step) {
    event.preventDefault();
    const next = editTimeline(
      project,
      control,
      step * (event.shiftKey ? 1000 : 100),
      step,
    );
    if (next !== project) {
      selectTimelineEdit(control, next);
      setProject(next);
    }
    return;
  }
  if (["Home", "End"].includes(event.key)) {
    event.preventDefault();
    if (watching() && !watchLeader()) {
      toast("Following review leader — click Back to editing to scrub locally.");
      return;
    }
    return seek(event.key === "Home" ? 0 : duration());
  }
  if (event.key === " ") {
    event.preventDefault();
    if (watching() && !watchLeader()) {
      toast("Following review leader — click Back to editing to control playback.");
      return;
    }
    void togglePlay();
    return;
  }
  if (
    !readOnly &&
    (event.ctrlKey || event.metaKey) &&
    event.key.toLowerCase() === "d" &&
    selection.kind === "scene"
  ) {
    event.preventDefault();
    return dispatchAction("duplicate-shot");
  }
  if (
    !readOnly &&
    event.key.toLowerCase() === "s" &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.altKey
  ) {
    event.preventDefault();
    dispatchAction("split");
    return;
  }
  if (
    !readOnly &&
    (event.key === "Delete" || event.key === "Backspace") &&
    !event.metaKey &&
    !event.ctrlKey
  ) {
    const focusedShot = event.target.closest?.("#timeline-panel [data-shot]")?.dataset.shot;
    const focusedCue = event.target.closest?.(".lyrics-track [data-cue]")?.dataset.cue;
    if (focusedShot && project.shots.length > 1) {
      event.preventDefault();
      setProject(removeShot(project, focusedShot, assets));
      return;
    }
    if (focusedCue !== undefined) {
      event.preventDefault();
      const cueIdx = Number(focusedCue);
      const cueObj = project.lyrics[cueIdx];
      if (cueObj) {
        const layers = { ...project.layers };
        delete layers[lyricLayerId(cueObj, cueIdx)];
        const next = {
          ...project,
          lyrics: project.lyrics.filter((_, i) => i !== cueIdx),
        };
        if (Object.keys(layers).length) next.layers = layers;
        else delete next.layers;
        setProject(next);
      }
      return;
    }
    if (selection.kind === "scene" && project.shots.length > 1) {
      event.preventDefault();
      dispatchAction("remove-shot");
      return;
    }
    if (selection.kind === "lyric" && selectedCueIndex() !== null) {
      event.preventDefault();
      dispatchAction("remove-cue");
      return;
    }
  }
  if ((event.key === "," || event.key === ".") && !event.metaKey && !event.ctrlKey) {
    event.preventDefault();
    if (watching() && !watchLeader()) {
      toast("Following review leader — click Back to editing to scrub locally.");
      return;
    }
    seek(timeMs + (event.key === "," ? -34 : 34));
    return;
  }
  if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
    event.preventDefault();
    if (watching() && !watchLeader()) {
      toast("Following review leader — click Back to editing to scrub locally.");
      return;
    }
    seek(
      timeMs +
        (event.key === "ArrowLeft" ? -1 : 1) * (event.shiftKey ? 1000 : 100),
    );
  }
});

window.addEventListener("popstate", () => {
  suppressRouteSync = true;
  try {
    const route = parseStudioRoute(location.href);
    for (const dlg of document.querySelectorAll("dialog[open]")) dlg.close();
    if (!guest) {
      const nextProject =
        (route.projectId && projects.find((p) => p.id === route.projectId)) ||
        project;
      if (nextProject.id !== project.id) {
        disconnectRoom();
        project = nextProject;
        audition = null;
        history.past.length = 0;
        history.future.length = 0;
      }
      if (route.createMode) createMode = route.createMode;
      view = route.explicitView ?? "studio";
    }
    mediaTab = route.mediaTab ?? "visuals";
    inspectorTab =
      route.inspectorTab === "style"
        ? "properties"
        : (route.inspectorTab ?? "properties");
    if (route.assistantMode) {
      assistantFor(project.id).mode = route.assistantMode;
    }
    selection = resolveRouteSelection(project, route.select) ?? projectSelection;
    timeMs = route.timeMs != null ? clamp(route.timeMs, 0, duration()) : 0;
    persist();
    renderView();
    scheduleThumbnails();
    if (!guest && route.roomId && route.roomId !== roomId) {
      void joinRoom(route.roomId);
    }
    if (route.dialog === "export") openJobs(false);
    else if (route.dialog === "jobs") openJobs(true);
    else if (route.dialog === "share") {
      document.querySelector("#share-dialog")?.showModal();
      drawShare();
      void requestGuestLinks();
    }
  } finally {
    suppressRouteSync = false;
  }
});

renderView();
syncUrl();
scheduleThumbnails();
persist();
if (initialRoom) void joinRoom(initialRoom);
if (initialRoute.dialog === "export" && !readOnly) openJobs(false);
else if (initialRoute.dialog === "jobs" && !guest) openJobs(true);
else if (initialRoute.dialog === "share") {
  document.querySelector("#share-dialog")?.showModal();
  drawShare();
  void requestGuestLinks();
}
if (!guest) {
  void jsonRequest("/api/assistant")
    .then((config) => {
      Object.assign(assistantConfig, config);
      if (view === "create" && createMode === "scratch") renderView();
      if (view === "studio") {
        drawMedia();
        drawTimeline();
        if (
          inspectorTab === "layers" ||
          (inspectorTab === "properties" &&
            (selection.kind === "master" || selection.kind === "scene"))
        ) {
          drawInspector();
          decorate();
        }
      }
      refreshAssistant();
    })
    .catch(() => {});
  void syncGenerations();
  void fetch("/api/config")
    .then((res) => res.json())
    .then((config) => {
      cloudEnabled = Boolean(config.cloudEnabled);
      if (document.querySelector("#export-dialog")?.open && cloudEnabled) {
        exportMode = "cloud";
        drawExport();
      }
      for (const job of jobs) {
        if (job.status === "submitting" && job.payload && !job.id)
          job.status = "uncertain";
      }
      monitorCloud();
    })
    .catch(() => {});
}
