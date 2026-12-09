import assert from "node:assert/strict";
import test from "node:test";
import { greenhouseProject } from "../src/greenhouse.mjs";
import {
  formatStudioUrl,
  parseStudioRoute,
  resolveRouteSelection,
  serializeSelectionParam,
} from "../src/router.mjs";

test("parseStudioRoute parses studio project slugs, workspace views, and UI query state", () => {
  const studio = parseStudioRoute(
    "https://studio.example/studio/the-last-greenhouse?t=14.25&select=scene:2&tab=captions&bin=music&dialog=export",
  );
  assert.equal(studio.explicitView, "studio");
  assert.equal(studio.projectId, "the-last-greenhouse");
  assert.equal(studio.timeMs, 14250);
  assert.deepEqual(studio.select, { kind: "scene", ref: "2" });
  assert.equal(studio.inspectorTab, "layers");
  assert.equal(studio.mediaTab, "tracks");
  assert.equal(studio.dialog, "export");

  const scratch = parseStudioRoute("https://studio.example/create/scratch");
  assert.equal(scratch.explicitView, "create");
  assert.equal(scratch.createMode, "scratch");

  const library = parseStudioRoute("https://studio.example/library");
  assert.equal(library.explicitView, "library");

  const room = "b".repeat(32);
  const shared = parseStudioRoute(`https://studio.example/?room=${room}&t=6.5`);
  assert.equal(shared.explicitView, "studio");
  assert.equal(shared.roomId, room);
  assert.equal(shared.timeMs, 6500);
});

test("resolveRouteSelection and formatStudioUrl round-trip selections and keep guest URLs scoped", () => {
  const sceneSel = resolveRouteSelection(greenhouseProject, {
    kind: "scene",
    ref: "2",
  });
  assert.deepEqual(sceneSel, {
    kind: "scene",
    id: greenhouseProject.shots[1].id,
  });
  assert.equal(serializeSelectionParam(greenhouseProject, sceneSel), "scene:2");

  const lyricSel = resolveRouteSelection(greenhouseProject, {
    kind: "lyric",
    ref: "1",
  });
  assert.equal(lyricSel.kind, "lyric");
  assert.equal(serializeSelectionParam(greenhouseProject, lyricSel), "lyric:1");

  const formatted = formatStudioUrl({
    view: "studio",
    project: greenhouseProject,
    timeMs: 14000,
    selection: sceneSel,
    inspectorTab: "assistant",
    assistantMode: "video",
    mediaTab: "tracks",
    dialog: "share",
  });
  assert.equal(
    formatted,
    "/studio/the-last-greenhouse?t=14&select=scene%3A2&tab=ai&mode=video&bin=music&dialog=share",
  );

  const room = "c".repeat(32);
  const guestFormatted = formatStudioUrl({
    view: "studio",
    project: greenhouseProject,
    roomId: room,
    guest: true,
    timeMs: 8500,
    selection: sceneSel,
    inspectorTab: "layers",
  });
  assert.equal(guestFormatted, `/?room=${room}&t=8.5&select=scene%3A2`);
});
