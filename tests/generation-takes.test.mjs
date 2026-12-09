import assert from "node:assert/strict";
import test from "node:test";
import { assistantPanel } from "../src/advanced-view.mjs";
import {
  greenhouseProject as project,
  greenhouseTrack,
} from "../src/greenhouse.mjs";
import { createGeneratedProject } from "../src/studio.mjs";
import {
  captureTakeTarget,
  resolveTakeTarget,
  timelineAppendCapacity,
  useVisualTake,
} from "../src/generation-takes.mjs";

const shot = project.shots[2];
const frozen = captureTakeTarget(project, {
  kind: "scene",
  id: shot.id,
  name: shot.name,
});
const asset = {
  id: "take-02",
  name: "Night bloom",
  kind: "video",
  durationMs: 8000,
};

test("a take fits the original slot and preserves cut timing, motion, cues, and audio", () => {
  const current = {
    ...project,
    shots: project.shots.map((scene) =>
      scene === shot ? { ...scene, motion: "push" } : scene,
    ),
  };
  const next = useVisualTake(current, frozen, asset);
  assert.deepEqual(next.shots[2], {
    ...shot,
    assetId: asset.id,
    name: asset.name,
    motion: "push",
    sourceStartMs: 0,
  });
  assert.equal(next.shots[1], project.shots[1]);
  assert.equal(next.shots[3], project.shots[3]);
  assert.equal(next.lyrics, project.lyrics);
  assert.equal(next.audio, project.audio);
});

test("a take waits in the library if the original slot changed, disappeared, or needs a longer clip", () => {
  assert.throws(
    () =>
      useVisualTake(
        { ...project, shots: project.shots.filter((scene) => scene !== shot) },
        frozen,
        asset,
      ),
    /removed/,
  );
  const reCut = {
    ...project,
    shots: project.shots.map((scene) =>
      scene === shot ? { ...scene, endMs: scene.endMs + 40 } : scene,
    ),
  };
  assert.throws(() => useVisualTake(reCut, frozen, asset), /changed/);
  assert.throws(
    () => useVisualTake(project, frozen, { ...asset, durationMs: 3000 }),
    /too short/,
  );
});

test("inserts a generated clip at the Greenhouse playhead and keeps the surrounding trims", () => {
  const first = project.shots[0];
  const job = {
    id: "greenhouse-clip",
    ...captureTakeTarget(project, {
      kind: "timeline",
      startMs: 5000,
      name: "Timeline at 00:03",
    }),
  };
  const video = { ...asset, durationMs: 3000 };
  const placement = resolveTakeTarget(project, job);
  assert.equal(placement.startMs, 5000);
  assert.equal(placement.endMs, 8840);
  const next = useVisualTake(project, job, video);
  assert.deepEqual(next.shots[0], { ...first, endMs: 5000 });
  assert.deepEqual(next.shots[1], {
    id: placement.id,
    assetId: video.id,
    name: video.name,
    motion: "still",
    startMs: 5000,
    endMs: 8000,
    sourceStartMs: 0,
  });
  assert.deepEqual(
    { ...next.shots[2], id: first.id },
    {
      ...first,
      startMs: 8000,
      sourceStartMs: 6000,
    },
  );
  assert.notEqual(next.shots[2].id, first.id);
  assert.deepEqual(next.shots.slice(3), project.shots.slice(1));
  assert.equal(next.range, project.range);
  assert.equal(next.audio, project.audio);
  assert.equal(next.lyrics, project.lyrics);
  assert.equal(useVisualTake(next, job, video), next);
});

test("retains the generated clip in Media if an editor changes its timeline anchor", () => {
  const job = {
    id: "changed-clip",
    ...captureTakeTarget(project, { kind: "timeline", startMs: 5000 }),
  };
  const edited = {
    ...project,
    shots: [
      { ...project.shots[0], sourceStartMs: 200 },
      ...project.shots.slice(1),
    ],
  };
  assert.throws(() => useVisualTake(edited, job, asset), /changed.*Media/);
});

test("fills only the available gap and preserves a short slot's neighboring trim", () => {
  const first = project.shots[0];
  const withGap = {
    ...project,
    shots: [{ ...first, endMs: 5000 }, ...project.shots.slice(1)],
  };
  const gap = {
    id: "gap",
    ...captureTakeTarget(withGap, { kind: "timeline", startMs: 6000 }),
  };
  const gapFilled = useVisualTake(withGap, gap, asset);
  assert.deepEqual(
    gapFilled.shots.map(({ startMs, endMs }) => [startMs, endMs]).slice(0, 3),
    [
      [2000, 5000],
      [6000, 8840],
      [8840, 13720],
    ],
  );
  const shortTail = {
    id: "short-tail",
    ...captureTakeTarget(project, { kind: "timeline", startMs: 5000 }),
  };
  const endTrimmed = useVisualTake(project, shortTail, {
    ...asset,
    durationMs: 3700,
  });
  assert.equal(endTrimmed.shots[1].endMs, 8590);
  assert.equal(endTrimmed.shots[2].endMs - endTrimmed.shots[2].startMs, 250);
  assert.equal(endTrimmed.shots[2].sourceStartMs, 6590);
});

test("appends a second generated clip after a project's opening video", () => {
  const opening = createGeneratedProject({
    title: "Opening shot",
    track: greenhouseTrack,
    artwork: { ...asset, id: "opening", durationMs: 6000 },
  });
  const take = {
    id: "second-shot",
    ...captureTakeTarget(opening, {
      kind: "timeline",
      placement: "append",
      startMs: 0,
    }),
  };
  assert.equal(take.target.startMs, 6000);
  assert.equal(take.target.endMs, greenhouseTrack.durationMs);
  const next = useVisualTake(opening, take, { ...asset, durationMs: 4500 });
  assert.deepEqual(next.range, { startMs: 0, endMs: 10500 });
  assert.equal(next.shots[0], opening.shots[0]);
  assert.equal(next.shots[1].startMs, 6000);
  assert.equal(next.shots[1].endMs, 10500);
  assert.equal(next.audio, opening.audio);
  assert.equal(next.lyrics, opening.lyrics);
  assert.equal(useVisualTake(next, take, asset), next);

  const shortMaster = {
    ...opening,
    audio: { ...opening.audio, durationMs: 8000 },
  };
  const bounded = {
    id: "bounded",
    ...captureTakeTarget(shortMaster, {
      kind: "timeline",
      placement: "append",
    }),
  };
  assert.equal(useVisualTake(shortMaster, bounded, asset).range.endMs, 8000);
  assert.throws(
    () => useVisualTake(shortMaster, take, asset),
    /changed.*Media/,
  );
  assert.throws(() => useVisualTake(next, bounded, asset), /changed.*Media/);
});

test("bounds append capacity by the master origin and the maximum render length", () => {
  const lateExcerpt = {
    ...project,
    range: { startMs: 5000, endMs: 244000 },
    audio: { ...project.audio, projectOriginMs: 3000, durationMs: 300000 },
  };
  assert.equal(timelineAppendCapacity(lateExcerpt), 1000);
  const shortMaster = {
    ...project,
    audio: { ...project.audio, projectOriginMs: 1800, durationMs: 26500 },
  };
  assert.equal(timelineAppendCapacity(shortMaster), 300);
  assert.equal(
    timelineAppendCapacity({
      ...shortMaster,
      range: { ...shortMaster.range, endMs: 28200 },
    }),
    0,
  );
});

test("shows the timeline placement action on a generated video card", () => {
  const state = {
    mode: "video",
    targetKind: "timeline",
    selectionLabel: "Timeline at 00:03",
    selectedLabel: "Approach",
    videoEnabled: true,
    projectFormat: "portrait",
    timelineCanAppend: true,
    suggestedDuration: 4,
    drafts: {},
    pendingSubmissions: [],
    jobs: [],
  };
  assert.match(assistantPanel(state), /Audition.*add.*timeline/i);
  assert.match(
    assistantPanel(state),
    /name="placement" data-timeline-placement/,
  );
  assert.match(
    assistantPanel(state),
    /value="append" selected>After last clip/,
  );
  assert.match(
    assistantPanel({ ...state, timelineCanAppend: false }),
    /value="playhead" selected>At playhead/,
  );
  const job = {
    id: "ready-timeline",
    kind: "video",
    target: { kind: "timeline" },
    status: "complete",
    result: { asset },
    placement: { available: true },
  };
  const ready = assistantPanel({ ...state, jobs: [job] });
  assert.match(ready, /data-preview-take="ready-timeline"/);
  assert.match(ready, /data-use-take="ready-timeline">Add to timeline/);
  const replacement = assistantPanel({
    ...state,
    jobs: [{ ...job, target: { kind: "scene" } }],
  });
  assert.match(replacement, /data-use-take="ready-timeline">Use take/);
});

test("renders unified generation scroll container, capacity hints, audition exit, and disabled states", () => {
  const state = {
    mode: "video",
    targetKind: "timeline",
    selectionLabel: "Timeline at 00:09.00",
    selectedLabel: "Through the glass",
    videoEnabled: true,
    projectFormat: "portrait",
    timelineCanAppend: true,
    timelineAppendMs: 2772,
    timelinePlacement: "playhead",
    suggestedDuration: 5,
    drafts: {},
    pendingSubmissions: [],
    jobs: [
      {
        id: "ready-clip",
        kind: "video",
        target: { kind: "timeline", name: "Timeline at 00:09.00" },
        status: "complete",
        result: { asset },
        placement: { available: true },
      },
    ],
  };
  const html = assistantPanel(state);
  const scrollStart = html.indexOf("assistant-generation-scroll");
  const listStart = html.indexOf("generation-list");
  const formStart = html.indexOf("generation-form");
  assert.ok(scrollStart > 0 && listStart > scrollStart && formStart > listStart);
  assert.match(html, /data-action="clear-timeline-target">Use selected scene/);
  assert.match(html, /value="playhead" selected>At playhead/);
  assert.match(html, /After last clip \(2\.8 s available\)/);

  const auditioning = assistantPanel({ ...state, auditionId: "ready-clip" });
  assert.match(auditioning, /data-action="clear-audition">Stop audition/);

  const watching = assistantPanel({
    ...state,
    watching: true,
    jobs: [
      {
        ...state.jobs[0],
        placement: { available: false },
      },
    ],
  });
  assert.match(watching, /Leave Watch Together to audition or place this take\./);

  const disabled = assistantPanel({ ...state, videoEnabled: false, jobs: [] });
  assert.match(disabled, /Generating clip is unavailable on this server\./);
  assert.match(disabled, /<button class="primary" disabled>/);
});
