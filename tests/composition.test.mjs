import assert from "node:assert/strict";
import test from "node:test";
import {
  buildComposition,
  collectCompositionAssets,
} from "../src/composition.mjs";
import { previewManifest } from "../src/preview-media.mjs";

const project = {
  id: "demo",
  title: "Night Signal",
  mixRevisionId: "mix-07",
  audio: { assetId: "original-audio", projectOriginMs: 0 },
  range: { startMs: 48000, endMs: 60000 },
  shots: [
    { id: "a", assetId: "unused", startMs: 40000, endMs: 47000 },
    { id: "b", assetId: "art", startMs: 47000, endMs: 54000, motion: "push" },
    {
      id: "c",
      assetId: "clip",
      startMs: 54000,
      endMs: 63000,
      sourceStartMs: 1500,
    },
  ],
  lyrics: [
    {
      startMs: 47000,
      endMs: 51700,
      text: "Leave the station lights on",
      words: [
        { startMs: 47000, endMs: 48150, text: "Leave" },
        { startMs: 48150, endMs: 48400, text: "the" },
      ],
    },
    { startMs: 59000, endMs: 61000, text: "Wait for me" },
  ],
  look: {
    lyrics: "karaoke",
    title: true,
    accent: "#d6fd83",
    template: "cinematic",
  },
  format: "portrait",
};

const asset = (id) => {
  if (id === "clip") return { src: "/media/tunnel.mp4", kind: "video" };
  return {
    src: "/media/" + id + ".jpg",
    kind: id === "original-audio" ? "audio" : "image",
  };
};

test("includes only selected media and retains the mix as an audio dependency", () => {
  assert.deepEqual(collectCompositionAssets(project), [
    { assetId: "original-audio", kind: "audio" },
    { assetId: "art", kind: "visual" },
    { assetId: "clip", kind: "visual" },
  ]);
});

test("keeps visual and lyric time relative to the selected source range", () => {
  const result = buildComposition(project, asset);
  assert.deepEqual(
    {
      width: result.width,
      height: result.height,
      durationMs: result.durationMs,
      fps: result.fps,
    },
    { width: 720, height: 1280, durationMs: 12000, fps: 30 },
  );
  assert.match(result.html, /<ef-audio[^>]+sourcein="48s"[^>]+sourceout="60s"/);
  assert.match(
    result.html,
    /<ef-video[^>]+sourcein="1.5s"[^>]+sourceout="7.5s"[^>]+mute/,
  );
  const captionJson = result.html.match(
    /<script type="application\/json"[^>]*>(.*?)<\/script>/s,
  )[1];
  assert.deepEqual(JSON.parse(captionJson).segments, [
    {
      start: 0,
      end: 3.7,
      text: "Leave the station lights on",
      words: [
        { start: 0, end: 0.15, text: "Leave" },
        { start: 0.15, end: 0.4, text: "the" },
      ],
    },
    { start: 11, end: 12, text: "Wait for me" },
  ]);
});

test("only the preview resolver adds the private media locator", () => {
  const route = previewManifest("/media/tunnel.mp4");
  assert.equal(route, "/api/media-preview?src=%2Fmedia%2Ftunnel.mp4");
  const preview = buildComposition(project, (id) => ({
    ...asset(id),
    previewManifest: route,
  })).html;
  assert.match(
    preview,
    /<ef-video[^>]*src="\/media\/tunnel.mp4"[^>]*variants="\/api\/media-preview\?src=%2Fmedia%2Ftunnel.mp4"/,
  );
  assert.doesNotMatch(preview, /<ef-(?:audio|image)[^>]*variants=/);
  assert.doesNotMatch(buildComposition(project, asset).html, /variants=/);
  const external = buildComposition(project, (id) => ({
    ...asset(id),
    previewManifest: previewManifest("/media/not-the-same-clip.mp4"),
  })).html;
  assert.doesNotMatch(external, /variants=/);
});

test("uses zero-based audio for a bounced asset while preserving caption and picture timing", () => {
  const bounced = {
    ...project,
    audio: { assetId: "original-audio", projectOriginMs: 48000 },
  };
  const full = buildComposition(project, asset).html;
  const render = buildComposition(bounced, asset).html;
  assert.equal(
    render,
    full.replace(
      'sourcein="48s" sourceout="60s"',
      'sourcein="0s" sourceout="12s"',
    ),
  );
});

test("emits file IDs for hosted media and escapes user text and caption data", () => {
  const text = '</script><img src=x onerror="alert(1)">';
  const render = buildComposition(
    {
      ...project,
      title: text,
      lyrics: [{ startMs: 48000, endMs: 49000, text }],
    },
    (id) => ({ fileId: `file_${id}`, kind: asset(id).kind }),
  );
  assert.match(render.html, /<ef-audio[^>]* file-id="file_original-audio"/);
  assert.match(render.html, /<ef-image[^>]* file-id="file_art"/);
  assert.doesNotMatch(render.html, /<img src=x/);
  const captionJson = render.html.match(
    /<script type="application\/json"[^>]*>(.*?)<\/script>/s,
  )[1];
  assert.equal(JSON.parse(captionJson).segments[0].text, text);
});

test("rejects a selection before the bounce and visual overlaps", () => {
  assert.throws(
    () =>
      buildComposition(
        { ...project, audio: { ...project.audio, projectOriginMs: 49000 } },
        asset,
      ),
    /audio origin/i,
  );
  const shots = project.shots.map((shot) =>
    shot.id === "b" ? { ...shot, endMs: 55000 } : shot,
  );
  assert.throws(
    () => buildComposition({ ...project, shots }, asset),
    /overlap/i,
  );
});
