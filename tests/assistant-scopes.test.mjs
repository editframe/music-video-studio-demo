import assert from "node:assert/strict";
import test from "node:test";
import * as assistant from "../src/assistant-edits.mjs";
import { readLayer } from "../src/layers.mjs";
import { editCueTiming } from "../src/studio.mjs";

const project = {
  id: "greenhouse",
  title: "The Last Greenhouse",
  trackId: "mix",
  mixRevisionId: "mix-01",
  audio: { assetId: "mix.mp3", durationMs: 32000 },
  range: { startMs: 0, endMs: 26000 },
  format: "portrait",
  look: { lyrics: "karaoke", lyricPosition: "bottom", accent: "#deff91" },
  shots: [
    { id: "a", name: "Arrival", startMs: 0, endMs: 10000, motion: "push" },
    { id: "b", name: "Growth", startMs: 10000, endMs: 26000, motion: "pan" },
  ],
  lyrics: [
    {
      id: "first",
      startMs: 1100,
      endMs: 2500,
      text: "Grow through concrete",
      words: [{ startMs: 1100, endMs: 1600, text: "Grow" }],
    },
    { id: "second", startMs: 3400, endMs: 4500, text: "Get back to green" },
  ],
};

const textEdit = {
  type: "set_lyric_text",
  cueId: "first",
  value: "Grow through glass",
};
const positionEdit = { type: "set_cue_position", cueId: "first", value: "top" };
const rangeEdit = { type: "set_range", startMs: 1000, endMs: 26000 };

test("reads the cue-ID and legacy timestamp operations as separate shapes", () => {
  const legacyEdit = {
    type: "set_lyric_text",
    startMs: 1100,
    endMs: 2500,
    value: "Grow",
  };
  const proposal = {
    message: "Lift the opening lyric.",
    operations: [textEdit, legacyEdit, positionEdit],
  };
  assert.deepEqual(assistant.readAssistantProposal(proposal), proposal);
  assert.throws(
    () =>
      assistant.readAssistantProposal({
        ...proposal,
        operations: [{ ...legacyEdit, cueId: "first" }],
      }),
    /fields/i,
  );
  assert.throws(
    () =>
      assistant.readAssistantProposal({
        ...proposal,
        operations: [{ ...positionEdit, value: "elsewhere" }],
      }),
    /position/i,
  );
});

test("previews the net effect in plain text without mutating the snapshot", () => {
  const changeset = assistant.previewAssistantEdits(project, [
    { type: "set_format", value: "portrait" },
    { type: "set_title", value: "First title" },
    textEdit,
    { type: "set_title", value: "After the Rain" },
  ]);
  assert.equal(changeset.next.title, "After the Rain");
  assert.equal(changeset.next.lyrics[0].text, "Grow through glass");
  assert.deepEqual(changeset.changes, [
    { label: "Title", before: "The Last Greenhouse", after: "After the Rain" },
    {
      label: "Lyric text",
      before: "Grow through concrete",
      after: "Grow through glass",
    },
  ]);
  assert.equal(project.title, "The Last Greenhouse");
  assert.equal(project.lyrics[0].words[0].text, "Grow");
});

test("shows a media replacement when the two assets share the same name", () => {
  const snapshot = structuredClone(project);
  snapshot.shots[0].assetId = "arrival-first.jpg";
  const proposal = assistant.previewAssistantEdits(
    snapshot,
    [
      {
        type: "replace_shot_artwork",
        shotId: "a",
        assetId: "arrival-second.jpg",
      },
    ],
    { assets: { "arrival-second.jpg": { kind: "image", name: "Arrival" } } },
  );
  assert.equal(proposal.next.shots[0].assetId, "arrival-second.jpg");
  assert.deepEqual(proposal.changes, [
    {
      label: "Scene artwork",
      before: "Arrival (current)",
      after: "Arrival (proposed)",
    },
  ]);
});

test("targets the requested cue even at coincident timestamps and retains independent edits", () => {
  const snapshot = structuredClone(project);
  Object.assign(snapshot.lyrics[1], { startMs: 1100, endMs: 2500 });
  const current = editCueTiming(structuredClone(snapshot), 0, "move", 4100);
  current.look.accent = "#c9d683";
  current.shots[0].motion = "pull";
  current.lyrics[1].text = "Green again";
  const result = assistant.applyScopedAssistantEdits(current, snapshot, [
    textEdit,
    positionEdit,
  ]);
  assert.equal(result.lyrics[0].text, "Grow through glass");
  assert.equal(result.lyrics[0].startMs, 5200);
  assert.equal(result.lyrics[0].words, undefined);
  assert.equal(result.lyrics[1].text, "Green again");
  assert.equal(result.look.accent, "#c9d683");
  assert.equal(result.shots[0].motion, "pull");
  assert.equal(result.layers["lyric:first"].position, "top");
  assert.equal(result.look.lyricPosition, "bottom");
});

test("updates vertical placement without overwriting an independent horizontal change", () => {
  const snapshot = {
    ...project,
    layers: {
      "lyric:first": { x: 0.3, y: 0.5, scale: 1.1 },
      "lyric:second": { y: 0.6 },
    },
  };
  const current = structuredClone(snapshot);
  current.layers["lyric:first"].x = 0.4;
  const result = assistant.applyScopedAssistantEdits(current, snapshot, [
    positionEdit,
  ]);
  assert.deepEqual(result.layers, {
    "lyric:first": { x: 0.4, scale: 1.1, position: "top" },
    "lyric:second": { y: 0.6 },
  });
  current.layers["lyric:first"].y = 0.7;
  assert.throws(
    () =>
      assistant.applyScopedAssistantEdits(current, snapshot, [positionEdit]),
    /changed/i,
  );
});

test("previews and applies title and waveform placement without disturbing concurrent style edits", () => {
  const snapshot = {
    ...project,
    layers: { title: { y: 0.2 }, waveform: { x: 0.4, startMs: 400 } },
  };
  const operations = [
    { type: "set_overlay_position", layerId: "title", value: "bottom" },
    { type: "set_overlay_position", layerId: "waveform", value: "center" },
  ];
  const proposal = { message: "Move the overlays.", operations };
  assert.deepEqual(assistant.readAssistantProposal(proposal), proposal);
  assert.throws(
    () =>
      assistant.readAssistantProposal({
        ...proposal,
        operations: [{ ...operations[0], layerId: "lyric:first" }],
      }),
    /overlay/i,
  );
  assert.deepEqual(
    assistant.previewAssistantEdits(snapshot, operations).changes,
    [
      { label: "Title position", before: "Custom", after: "Bottom" },
      {
        label: "Waveform position",
        before: "Bottom (default)",
        after: "Center",
      },
    ],
  );
  const current = structuredClone(snapshot);
  current.layers.title.scale = 1.3;
  current.layers.waveform.startMs = 800;
  const next = assistant.applyScopedAssistantEdits(
    current,
    snapshot,
    operations,
  );
  assert.deepEqual(next.layers, {
    title: { position: "bottom", scale: 1.3 },
    waveform: { position: "center", x: 0.4, startMs: 800 },
  });
  current.layers.title.y = 0.3;
  assert.throws(
    () => assistant.applyScopedAssistantEdits(current, snapshot, operations),
    /title position changed/i,
  );
});

test("previews and changes visibility with existing overlay controls", () => {
  const snapshot = {
    ...project,
    look: { ...project.look, title: true, overlay: true },
    layers: {
      title: { enabled: false, x: 0.4 },
      waveform: { enabled: true, scale: 1.3 },
    },
  };
  const operations = [
    { type: "set_title_visible", value: true },
    { type: "set_waveform", value: false },
  ];
  const preview = assistant.previewAssistantEdits(snapshot, operations);
  assert.deepEqual(preview.changes, [
    { label: "Title visibility", before: "Hidden", after: "Shown" },
    { label: "Waveform", before: "Shown", after: "Hidden" },
  ]);
  const result = assistant.applyScopedAssistantEdits(
    snapshot,
    snapshot,
    operations,
  );
  assert.equal(readLayer(result, "title").enabled, true);
  assert.equal(readLayer(result, "title").x, 0.4);
  assert.equal(readLayer(result, "waveform").enabled, false);
  assert.equal(readLayer(result, "waveform").scale, 1.3);
});

test("rejects conflicting text and range dependencies without applying earlier operations", () => {
  const current = structuredClone(project);
  current.lyrics[0].text = "Collaborator's opening lyric";
  assert.throws(
    () =>
      assistant.applyScopedAssistantEdits(current, project, [
        { type: "set_title", value: "After the Rain" },
        textEdit,
      ]),
    /changed/i,
  );
  assert.equal(current.title, project.title);

  current.shots[0].endMs = 12000;
  current.shots[1].startMs = 12000;
  assert.throws(
    () => assistant.applyScopedAssistantEdits(current, project, [rangeEdit]),
    /changed/i,
  );

  const mixChanged = { ...project, mixRevisionId: "mix-02" };
  assert.throws(
    () => assistant.applyScopedAssistantEdits(mixChanged, project, [rangeEdit]),
    /changed/i,
  );

  const appearanceChanged = structuredClone(project);
  appearanceChanged.shots[0].motion = "pull";
  assert.equal(
    assistant.applyScopedAssistantEdits(appearanceChanged, project, [rangeEdit])
      .shots[0].motion,
    "pull",
  );
});

test("never applies a legacy timestamp edit to a replacement occupying its original slot", () => {
  const legacyEdit = {
    type: "set_lyric_text",
    startMs: 1100,
    endMs: 2500,
    value: "Grow",
  };
  const retimed = editCueTiming(project, 0, "move", 4100);
  const result = assistant.applyScopedAssistantEdits(retimed, project, [
    legacyEdit,
  ]);
  assert.equal(result.lyrics[0].text, "Grow");

  const current = structuredClone(project);
  current.lyrics[0].id = "replacement";
  assert.throws(
    () => assistant.applyScopedAssistantEdits(current, project, [legacyEdit]),
    /lyric.*changed/i,
  );
});
