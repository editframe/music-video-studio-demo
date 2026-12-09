import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { LoroDoc, UndoManager } from "loro-crdt";
import {
  importRoomUpdate,
  readRoomState,
  writeRoomState,
} from "../src/room-document.mjs";
import { createGuestLinks } from "../server/guest-links.mjs";
import { createRoomHandler } from "../server/rooms.mjs";
import { connectRoom } from "../src/collaboration.mjs";
import { art, changeRange, createProject, splitShot } from "../src/studio.mjs";
import { tracks } from "../src/tracks.mjs";

function fixture() {
  const track = tracks[0];
  const project = createProject(track);
  return {
    project,
    track,
    assets: {
      ...art,
      [track.audioAssetId]: {
        src: "/media/" + track.audioAssetId,
        kind: "audio",
        name: track.title,
      },
    },
  };
}

function copy(bytes) {
  const doc = new LoroDoc();
  importRoomUpdate(doc, bytes);
  return doc;
}

function change(doc, transform) {
  const before = readRoomState(doc);
  const version = doc.version();
  writeRoomState(doc, transform(structuredClone(before)), before);
  return doc.export({ mode: "update", from: version });
}

function reads(doc) {
  return readRoomState(doc).project;
}

test("independent peer edits merge through room CRDT containers", () => {
  const seed = new LoroDoc();
  writeRoomState(seed, fixture());
  const initial = seed.export({ mode: "snapshot" });
  const alice = copy(initial);
  const bob = copy(initial);
  const aliceUpdate = change(alice, (state) => {
    state.project.title = "A new title";
    state.project.shots[0].motion = "still";
    state.project.lyrics[0].text = "A new first line";
    delete state.project.lyrics[0].words;
    return state;
  });
  const bobUpdate = change(bob, (state) => {
    state.project.format = "square";
    state.project.shots[0].name = "A renamed shot";
    state.project.lyrics[0].endMs += 100;
    state.project.look.accent = "#ffaa55";
    return state;
  });
  importRoomUpdate(alice, bobUpdate);
  importRoomUpdate(bob, aliceUpdate);
  assert.deepEqual(reads(alice), reads(bob));
  assert.equal(reads(alice).title, "A new title");
  assert.equal(reads(alice).format, "square");
  assert.equal(reads(alice).shots[0].motion, "still");
  assert.equal(reads(alice).shots[0].name, "A renamed shot");
  assert.equal(reads(alice).lyrics[0].text, "A new first line");
  assert.equal(reads(alice).lyrics[0].endMs, reads(seed).lyrics[0].endMs + 100);
  assert.equal(reads(alice).lyrics[0].words, undefined);
  assert.equal(reads(alice).look.accent, "#ffaa55");
});

test("concurrent scene additions converge with a contiguous selection", () => {
  const seed = new LoroDoc();
  writeRoomState(seed, fixture());
  const initial = seed.export({ mode: "snapshot" });
  const left = copy(initial);
  const right = copy(initial);
  const initialProject = reads(seed);
  const first = initialProject.shots[0];
  const last = initialProject.shots.at(-1);
  const leftUpdate = change(left, (state) => ({
    ...state,
    project: splitShot(state.project, first.id, first.startMs + 1600),
  }));
  const rightUpdate = change(right, (state) => ({
    ...state,
    project: splitShot(state.project, last.id, last.endMs - 1100),
  }));
  importRoomUpdate(left, rightUpdate);
  importRoomUpdate(right, leftUpdate);
  assert.deepEqual(reads(left), reads(right));
  const { shots, range } = reads(left);
  assert.equal(shots.length, initialProject.shots.length + 2);
  assert.equal(shots[0].startMs, range.startMs);
  assert.equal(shots.at(-1).endMs, range.endMs);
  for (const [index, shot] of shots.entries()) {
    assert.ok(shot.endMs - shot.startMs >= 250);
    if (index) assert.equal(shot.startMs, shots[index - 1].endMs);
  }
});

test("undo only reverts local editing while peer edits remain", () => {
  const seed = new LoroDoc();
  writeRoomState(seed, fixture());
  const initial = seed.export({ mode: "snapshot" });
  const left = copy(initial);
  const right = copy(initial);
  const undo = new UndoManager(left, { mergeInterval: 0 });
  change(left, (state) => {
    state.project.title = "Local title";
    return state;
  });
  const remote = change(right, (state) => {
    state.project.look.accent = "#11ccaa";
    return state;
  });
  importRoomUpdate(left, remote);
  assert.equal(undo.undo(), true);
  assert.equal(reads(left).title, reads(seed).title);
  assert.equal(reads(left).look.accent, "#11ccaa");
  assert.equal(undo.redo(), true);
  assert.equal(reads(left).title, "Local title");
  undo.free();
});

async function startServer(
  dataDir,
  guestLinks = createGuestLinks({ dataDir }),
) {
  const handler = createRoomHandler({ dataDir, guestLinks });
  const server = createServer((req, res) => {
    if (req.headers["x-test-account"]) req.studioIdentity = { userId: "owner" };
    if (req.headers["x-test-guest"]) {
      const [roomId, role, token] = req.headers["x-test-guest"].split(" ");
      req.guestAccess = { roomId, role, token };
    }
    void handler(req, res).then((handled) => {
      if (!handled) res.writeHead(404).end();
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    base: "http://127.0.0.1:" + server.address().port,
    handler,
    guestLinks,
    close() {
      server.closeAllConnections();
      return new Promise((resolve) => server.close(resolve));
    },
  };
}

const posted = (state, headers = {}) => ({
  method: "POST",
  headers: { "Content-Type": "application/json", ...headers },
  body: JSON.stringify(state),
});

const account = { "x-test-account": "yes" };

async function temporaryRoom(t, source = fixture()) {
  const dataDir = await mkdtemp(join(tmpdir(), "studio-room-guest-"));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const server = await startServer(dataDir);
  t.after(() => server.close());
  const response = await fetch(server.base + "/api/rooms", posted(source));
  assert.equal(response.status, 201);
  const { id } = await response.json();
  return { server, dataDir, id, room: server.base + "/api/rooms/" + id };
}

test("signed-in accounts manage separate guest links per room", async (t) => {
  const { room } = await temporaryRoom(t);
  const path = room + "/links";
  assert.equal((await fetch(path)).status, 401);
  const crossSite = await fetch(
    path,
    posted(
      { role: "viewer" },
      {
        ...account,
        Origin: "https://elsewhere.example",
      },
    ),
  );
  assert.equal(crossSite.status, 403);
  assert.deepEqual(await (await fetch(path, { headers: account })).json(), {
    links: { viewer: null, editor: null },
  });
  const created = await fetch(path, posted({ role: "viewer" }, account));
  assert.equal(created.status, 200);
  const { links } = await created.json();
  assert.match(links.viewer.url, /^\/guest\/[A-Za-z0-9_-]{43}$/);
  assert.equal(links.viewer.role, "viewer");
  assert.equal(links.editor, null);
  const edit = await fetch(path, posted({ role: "editor" }, account));
  const both = (await edit.json()).links;
  assert.deepEqual(both.viewer, links.viewer);
  assert.notEqual(both.editor.url, both.viewer.url);
  const revoked = await fetch(path + "?role=viewer", {
    method: "DELETE",
    headers: account,
  });
  assert.deepEqual(await revoked.json(), {
    links: { viewer: null, editor: both.editor },
  });
});

const guestHeader = ({ roomId, role, token }) => ({
  "x-test-guest": `${roomId} ${role} ${token}`,
});

async function invite(room, server, role) {
  const response = await fetch(room + "/links", posted({ role }, account));
  assert.equal(response.status, 200);
  const { links } = await response.json();
  return server.guestLinks.resolve(links[role].url.slice("/guest/".length));
}

const applyUpdate = (room, bytes, headers = {}) =>
  fetch(room + "/update", {
    method: "POST",
    headers: { "Content-Type": "application/octet-stream", ...headers },
    body: bytes,
  });

async function roomPeer(room, headers) {
  const response = await fetch(room, { headers });
  assert.equal(response.status, 200);
  return copy(Buffer.from((await response.json()).snapshot, "base64"));
}

test("guest grants persist privately without elevating Viewer links", async (t) => {
  const { room, server, dataDir } = await temporaryRoom(t);
  const [viewer, editor] = await Promise.all([
    invite(room, server, "viewer"),
    invite(room, server, "editor"),
  ]);
  assert.deepEqual(await server.guestLinks.resolve(viewer.token), viewer);
  const reopened = createGuestLinks({ dataDir });
  assert.deepEqual(await reopened.resolve(editor.token), editor);
  assert.deepEqual(await reopened.resolve(viewer.token), viewer);
  assert.equal(await reopened.resolve(viewer.token + "="), null);
  const alphabet =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  const paddingAlias =
    viewer.token.slice(0, -1) +
    alphabet[alphabet.indexOf(viewer.token.at(-1)) + 1];
  assert.deepEqual(
    Buffer.from(paddingAlias, "base64url"),
    Buffer.from(viewer.token, "base64url"),
  );
  assert.equal(await reopened.resolve(paddingAlias), null);
  assert.equal((await stat(join(dataDir, "guest-links"))).mode & 0o777, 0o700);
  assert.equal(
    (await stat(join(dataDir, "guest-links", "links.json"))).mode & 0o777,
    0o600,
  );
  const replacement = await invite(room, server, "viewer");
  assert.notEqual(replacement.token, viewer.token);
  assert.equal(await server.guestLinks.resolve(viewer.token), null);
  const restarted = createGuestLinks({ dataDir });
  assert.equal(await restarted.resolve(viewer.token), null);
  assert.deepEqual(await restarted.resolve(replacement.token), replacement);
  assert.deepEqual(await restarted.resolve(editor.token), editor);
});

test("guest editor changes timeline, title and styling only with accepted room media", async (t) => {
  const source = fixture();
  const known = "00000000-0000-0000-0000-000000000001.mp4";
  const unrelated = "00000000-0000-0000-0000-000000000002.mp4";
  source.assets[known] = {
    src: "/api/assets/" + known,
    name: "Room clip",
    kind: "video",
  };
  const { room, server, id } = await temporaryRoom(t, source);
  const viewer = guestHeader(await invite(room, server, "viewer"));
  const editorGrant = await invite(room, server, "editor");
  const editor = guestHeader(editorGrant);
  const editorDoc = await roomPeer(room, editor);
  const undo = new UndoManager(editorDoc, { mergeInterval: 0 });
  t.after(() => {
    undo.free();
    editorDoc.free();
  });

  assert.equal(
    (await fetch(room + "/links", { headers: { ...account, ...editor } }))
      .status,
    403,
  );
  assert.equal(
    (await fetch(room + "/links", posted({ role: "editor" }, viewer))).status,
    403,
  );
  assert.equal(
    (await fetch(server.base + "/api/rooms", posted(source, editor))).status,
    403,
  );
  assert.equal(
    (
      await fetch(server.base + "/api/rooms/" + "a".repeat(32), {
        headers: editor,
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await fetch(room, {
        headers: guestHeader({ ...editorGrant, role: "viewer" }),
      })
    ).status,
    403,
  );

  const originalCount = reads(editorDoc).shots.length;
  const allowed = change(editorDoc, (state) => {
    const shot = state.project.shots[0];
    const project = splitShot(state.project, shot.id, shot.startMs + 1000);
    project.title = "Guest cut";
    project.shots[0].assetId = known;
    project.look.accent = "#11ccaa";
    project.layers = { title: { x: 0.25 } };
    project.lyrics.push({
      id: "guest-line",
      startMs: shot.startMs,
      endMs: shot.startMs + 1000,
      text: "Guest lyric",
    });
    return { ...state, project };
  });
  assert.equal((await applyUpdate(room, allowed, viewer)).status, 403);
  assert.equal((await applyUpdate(room, allowed, editor)).status, 204);
  const edited = await roomPeer(room, viewer);
  assert.equal(reads(edited).title, "Guest cut");
  assert.equal(reads(edited).shots.length, originalCount + 1);
  assert.equal(reads(edited).shots[0].assetId, known);
  assert.equal(reads(edited).look.accent, "#11ccaa");
  assert.equal(reads(edited).layers.title.x, 0.25);
  assert.equal(
    reads(edited).lyrics.find(({ id }) => id === "guest-line").text,
    "Guest lyric",
  );
  assert.equal(await server.handler.canReadAsset(id, known), true);
  assert.equal(await server.handler.canReadAsset(id, unrelated), false);
  assert.equal(await server.handler.canReadAsset("a".repeat(32), known), false);
  assert.equal(
    await server.handler.canReadAsset(id, source.track.audioAssetId),
    false,
  );

  const beforeUndo = editorDoc.version();
  assert.equal(undo.undo(), true);
  assert.equal(
    (
      await applyUpdate(
        room,
        editorDoc.export({ mode: "update", from: beforeUndo }),
        editor,
      )
    ).status,
    204,
  );
  edited.free();
  beforeUndo.free();

  const probe = async (mutate) => {
    const candidate = await roomPeer(room, viewer);
    const version = candidate.version();
    try {
      mutate(candidate);
      candidate.commit();
      return await applyUpdate(
        room,
        candidate.export({ mode: "update", from: version }),
        editor,
      );
    } finally {
      version.free();
      candidate.free();
    }
  };
  const newAsset = {
    src: "/api/assets/" + unrelated,
    kind: "video",
    name: "Private clip",
  };
  assert.equal(
    (
      await probe((candidate) =>
        candidate.getMap("assets").set(unrelated, newAsset),
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await probe((candidate) => {
        const assets = candidate.getMap("assets");
        assets.set(unrelated, newAsset);
        assets.delete(unrelated);
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await probe((candidate) => {
        const hidden = candidate
          .getMap("scenes")
          .ensureMergeableMap("unlisted");
        hidden.set("assetId", unrelated);
        hidden.delete("assetId");
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await probe((candidate) => {
        const project = candidate.getMap("project");
        const mix = project.get("source");
        project.set("source", { ...mix, mixRevisionId: "different-mix" });
      })
    ).status,
    403,
  );
  const final = await roomPeer(room, viewer);
  assert.equal(await server.handler.canReadAsset(id, unrelated), false);
  assert.equal(reads(final).title, source.project.title);
  assert.equal(reads(final).shots.length, originalCount);
  final.free();
});

test(
  "room transport broadcasts presence and committed updates and restores the snapshot",
  { timeout: 5000 },
  async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "studio-rooms-test-"));
    let server;
    const streams = new AbortController();
    try {
      server = await startServer(dataDir);
      assert.equal(
        (
          await fetch(
            server.base + "/api/rooms",
            posted(fixture(), { origin: "https://example.net" }),
          )
        ).status,
        403,
      );
      const created = await fetch(
        server.base + "/api/rooms",
        posted(fixture()),
      );
      assert.equal(created.status, 201);
      const { id } = await created.json();
      assert.match(id, /^[a-f0-9]{32}$/);
      const route = "/api/rooms/" + id;
      const snapshot = Buffer.from(
        (await (await fetch(server.base + route)).json()).snapshot,
        "base64",
      );
      const alice = copy(snapshot);
      const stream = await fetch(
        server.base +
          route +
          "/events?client=00000000-0000-0000-0000-000000000001",
        { signal: streams.signal },
      );
      assert.match(stream.headers.get("content-type"), /^text\/event-stream/);
      const reader = stream.body.getReader();
      const decoder = new TextDecoder();
      let received = "";
      async function receive(marker) {
        while (!received.includes(marker)) {
          const chunk = await reader.read();
          assert.equal(chunk.done, false);
          received += decoder.decode(chunk.value, { stream: true });
        }
      }
      await receive("event: presence\n");
      await receive("event: document\n");
      const bobId = "00000000-0000-0000-0000-000000000002";
      const bobStream = await fetch(
        server.base + route + "/events?client=" + bobId + "&name=%3EBob%3C",
        { signal: streams.signal },
      );
      assert.equal(bobStream.status, 200);
      await receive(`"id":"${bobId}","name":"Bob"`);
      const update = change(alice, (state) => {
        state.project.title = "Durable title";
        return state;
      });
      const result = await fetch(server.base + route + "/update", {
        method: "POST",
        headers: { "Content-Type": "application/octet-stream" },
        body: update,
      });
      assert.equal(result.status, 204);
      await receive(Buffer.from(update).toString("base64"));
      assert.ok(received.includes(Buffer.from(update).toString("base64")));
      streams.abort();
      await server.close();
      server = await startServer(dataDir);
      const after = await fetch(server.base + route);
      const restored = copy(
        Buffer.from((await after.json()).snapshot, "base64"),
      );
      assert.equal(reads(restored).title, "Durable title");
    } finally {
      streams.abort();
      await server?.close();
      await rm(dataDir, { recursive: true, force: true });
    }
  },
);

test("room creation rejects external or malformed media references", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "studio-rooms-test-"));
  const server = await startServer(dataDir);
  try {
    const state = fixture();
    state.assets[state.track.audioAssetId].src =
      "https://example.com/sample.mp3";
    const result = await fetch(server.base + "/api/rooms", posted(state));
    assert.equal(result.status, 400);
    assert.match((await result.json()).error, /media/i);
  } finally {
    await server.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("rejected updates leave accepted history intact and can be followed by valid edits", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "studio-rooms-test-"));
  const server = await startServer(dataDir);
  try {
    const state = fixture();
    const created = await fetch(server.base + "/api/rooms", posted(state));
    assert.equal(created.status, 201);
    const { id } = await created.json();
    const route = server.base + "/api/rooms/" + id;
    const initial = (await (await fetch(route)).json()).snapshot;
    const bad = copy(Buffer.from(initial, "base64"));
    const version = bad.version();
    const media = state.assets[state.track.audioAssetId];
    bad.getMap("assets").set(state.track.audioAssetId, {
      ...media,
      src: "//example.net/audio.mp3",
    });
    const send = (bytes) =>
      fetch(route + "/update", {
        method: "POST",
        headers: { "Content-Type": "application/octet-stream" },
        body: bytes,
      });
    assert.equal(
      (await send(bad.export({ mode: "update", from: version }))).status,
      400,
    );
    assert.equal((await (await fetch(route)).json()).snapshot, initial);
    const good = copy(Buffer.from(initial, "base64"));
    const edit = change(good, (next) => {
      next.project.title = "A safe follow-on";
      return next;
    });
    assert.equal((await send(edit)).status, 204);
    const accepted = (await (await fetch(route)).json()).snapshot;
    assert.equal((await send(edit)).status, 204);
    assert.equal((await (await fetch(route)).json()).snapshot, accepted);
    assert.equal(
      reads(copy(Buffer.from(accepted, "base64"))).title,
      "A safe follow-on",
    );
  } finally {
    await server.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

const reviewLeader = "00000000-0000-0000-0000-000000000001";
const reviewFollower = "00000000-0000-0000-0000-000000000002";
const leaderKey = "00000000-0000-0000-0000-000000000011";
const followerKey = "00000000-0000-0000-0000-000000000022";

async function reviewEvents(room, client, key, { name, signal, headers } = {}) {
  const query = new URLSearchParams({
    client,
    reviewKey: key,
    name: name ?? "",
  });
  const deadline = AbortSignal.timeout(3000);
  const response = await fetch(room + "/events?" + query, {
    headers,
    signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
  });
  assert.equal(response.status, 200);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  async function nextEvent(event, match = () => true) {
    for (;;) {
      const end = buffer.indexOf("\n\n");
      if (end >= 0) {
        const lines = buffer.slice(0, end).split("\n");
        buffer = buffer.slice(end + 2);
        if (lines[0] !== `event: ${event}`) continue;
        const payload = JSON.parse(lines[1].slice("data: ".length));
        if (match(payload)) return payload;
      } else {
        const chunk = await reader.read();
        assert.equal(chunk.done, false, `Stream closed before ${event}`);
        buffer += decoder.decode(chunk.value, { stream: true });
      }
    }
  }
  return {
    nextEvent,
    nextReview: (match) => nextEvent("review", match),
    async closed() {
      return (await reader.read()).done;
    },
  };
}

const controlReview = (room, clientId, key, action, timeMs) =>
  fetch(
    room + "/review",
    posted({ clientId, action, timeMs }, { "X-Studio-Review-Key": key }),
  );

test(
  "replacing and revoking links ends only their live guest sessions",
  { timeout: 5000 },
  async (t) => {
    const { room, server } = await temporaryRoom(t);
    const viewer = guestHeader(await invite(room, server, "viewer"));
    const editor = guestHeader(await invite(room, server, "editor"));
    const streams = new AbortController();
    t.after(() => streams.abort());
    const view = await reviewEvents(room, reviewFollower, followerKey, {
      headers: viewer,
      signal: streams.signal,
    });
    const edit = await reviewEvents(room, reviewLeader, leaderKey, {
      headers: editor,
      signal: streams.signal,
    });
    assert.equal((await view.nextReview()).review, null);
    assert.equal((await edit.nextReview()).review, null);
    const review = (headers, clientId, reviewKey) =>
      fetch(
        room + "/review",
        posted(
          { clientId, action: "start", timeMs: 500 },
          { ...headers, "X-Studio-Review-Key": reviewKey },
        ),
      );
    assert.equal(
      (await review(viewer, reviewFollower, followerKey)).status,
      403,
    );
    assert.equal(
      (await review(editor, reviewFollower, followerKey)).status,
      403,
    );
    assert.equal((await review(editor, reviewLeader, leaderKey)).status, 200);
    assert.equal((await view.nextReview()).review.leaderId, reviewLeader);

    const replacement = guestHeader(await invite(room, server, "viewer"));
    assert.equal(
      (await view.nextEvent("access-revoked")).reason,
      "Guest access ended.",
    );
    assert.equal(await view.closed(), true);
    assert.equal((await fetch(room, { headers: viewer })).status, 403);
    assert.equal((await fetch(room, { headers: replacement })).status, 200);
    assert.equal((await edit.nextReview()).review.leaderId, reviewLeader);

    assert.equal(
      (
        await fetch(room + "/links?role=editor", {
          method: "DELETE",
          headers: account,
        })
      ).status,
      200,
    );
    assert.equal(
      (await edit.nextEvent("access-revoked")).reason,
      "Guest access ended.",
    );
    assert.equal(await edit.closed(), true);
    assert.equal((await review(editor, reviewLeader, leaderKey)).status, 403);
    assert.equal(
      (await (await fetch(room, { headers: replacement })).json()).review,
      null,
    );
  },
);

test(
  "review streams keep the leader's playback through reconnects and clear on disconnect",
  { timeout: 5000 },
  async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "studio-room-review-"));
    const server = await startServer(dataDir);
    const firstLeaderConnection = new AbortController();
    const reconnectedLeader = new AbortController();
    const peers = new AbortController();
    try {
      const { id } = await (
        await fetch(server.base + "/api/rooms", posted(fixture()))
      ).json();
      const room = server.base + "/api/rooms/" + id;
      const lead = (action, timeMs) =>
        controlReview(room, reviewLeader, leaderKey, action, timeMs);
      const follow = (action, timeMs) =>
        controlReview(room, reviewFollower, followerKey, action, timeMs);
      const leader = await reviewEvents(room, reviewLeader, leaderKey, {
        signal: firstLeaderConnection.signal,
        name: "<Director>",
      });
      const follower = await reviewEvents(room, reviewFollower, followerKey, {
        signal: peers.signal,
      });
      assert.equal((await leader.nextReview()).review, null);
      assert.equal((await follower.nextReview()).review, null);
      const started = await lead("start", 700);
      assert.equal(started.status, 200);
      const initial = await started.json();
      assert.equal(initial.review.leaderId, reviewLeader);
      assert.equal(initial.review.leaderName, "Director");
      assert.equal(initial.review.playing, false);
      assert.equal(initial.review.timeMs, 700);
      assert.equal(initial.review.updatedAt <= initial.serverTimeMs, true);
      assert.doesNotMatch(JSON.stringify(initial), new RegExp(leaderKey));
      assert.deepEqual((await follower.nextReview()).review, initial.review);

      assert.equal((await follow("play")).status, 403);
      assert.equal((await follow("start")).status, 409);
      assert.equal(
        (await controlReview(room, reviewLeader, followerKey, "end")).status,
        403,
      );
      const takeover = await fetch(
        room +
          "/events?" +
          new URLSearchParams({
            client: reviewLeader,
            reviewKey: followerKey,
          }),
      );
      assert.equal(takeover.status, 409);
      assert.equal((await lead("seek", -1)).status, 400);
      assert.equal((await lead("seek", 500000)).status, 400);

      const playing = await (await lead("play")).json();
      assert.equal(playing.review.playing, true);
      assert.equal(playing.review.timeMs, 700);
      const sought = await (await lead("seek", 1700)).json();
      assert.equal(sought.review.playing, true);
      assert.ok(sought.review.revision > playing.review.revision);
      assert.deepEqual(
        (
          await follower.nextReview(
            (view) => view.reviewRevision === sought.reviewRevision,
          )
        ).review,
        sought.review,
      );

      const rejoined = await reviewEvents(room, reviewLeader, leaderKey, {
        signal: reconnectedLeader.signal,
        name: "Director",
      });
      assert.deepEqual((await rejoined.nextReview()).review, sought.review);
      firstLeaderConnection.abort();
      const overview = await (await fetch(room)).json();
      assert.deepEqual(overview.review, sought.review);
      reconnectedLeader.abort();
      const closed = await follower.nextReview(({ review }) => review === null);
      assert.ok(closed.reviewRevision > sought.reviewRevision);
      assert.equal((await (await fetch(room)).json()).review, null);

      assert.equal((await follow("start", 11970)).status, 200);
      const lastMoment = await (await follow("play")).json();
      const autoStop = await follower.nextReview(
        ({ review, reviewRevision }) =>
          reviewRevision > lastMoment.reviewRevision && !review?.playing,
      );
      assert.equal(autoStop.review.timeMs, 12000);
      assert.equal(autoStop.review.playing, false);
      assert.equal((await (await follow("end")).json()).review, null);

      assert.equal((await follow("start", 6500)).status, 200);
      const restarted = await (await follow("play")).json();
      const authored = copy(Buffer.from(overview.snapshot, "base64"));
      const shortened = change(authored, (state) => ({
        ...state,
        project: changeRange(
          state.project,
          { startMs: 48000, endMs: 50500 },
          state.track.durationMs,
        ),
      }));
      authored.free();
      assert.equal(
        (
          await fetch(room + "/update", {
            method: "POST",
            headers: { "Content-Type": "application/octet-stream" },
            body: shortened,
          })
        ).status,
        204,
      );
      const bounded = await follower.nextReview(
        ({ reviewRevision }) => reviewRevision > restarted.reviewRevision,
      );
      assert.equal(bounded.review.timeMs, 2500);
      assert.equal(bounded.review.playing, false);
    } finally {
      firstLeaderConnection.abort();
      reconnectedLeader.abort();
      peers.abort();
      await server.close();
      await rm(dataDir, { recursive: true, force: true });
    }
  },
);

test("a review client keeps newer stream state over an older HTTP acknowledgement", async (t) => {
  t.mock.method(Date, "now", () => 1733500800000);
  const project = new LoroDoc();
  writeRoomState(project, fixture());
  const snapshot = Buffer.from(project.export({ mode: "snapshot" })).toString(
    "base64",
  );
  project.free();
  const originalFetch = globalThis.fetch;
  const OriginalEvents = globalThis.EventSource;
  const notices = [];
  let session;
  let stream;
  let sent;
  let snapshotAt;

  class TestEvents extends EventTarget {
    static OPEN = 1;
    constructor(url) {
      super();
      this.url = url;
      this.readyState = TestEvents.OPEN;
      stream = this;
    }
    close() {
      this.readyState = 2;
    }
    review(payload) {
      this.dispatchEvent(
        new MessageEvent("review", { data: JSON.stringify(payload) }),
      );
    }
  }

  const reviewData = (revision, now, epoch = "test-epoch") => ({
    reviewEpoch: epoch,
    reviewRevision: revision,
    serverTimeMs: now,
    review:
      revision === 0
        ? null
        : {
            leaderId: reviewLeader,
            leaderName: "Director",
            timeMs: revision * 100,
            updatedAt: now - 1000,
            playing: true,
            revision,
          },
  });

  globalThis.EventSource = TestEvents;
  globalThis.fetch = async (url, options) => {
    if (url.endsWith("/review")) {
      sent = options;
      return Response.json(reviewData(2, Date.now() + 6000));
    }
    snapshotAt = Date.now();
    return Response.json({ snapshot, ...reviewData(2, snapshotAt + 6000) });
  };
  try {
    session = await connectRoom("a".repeat(32), {
      onReview: (view) => notices.push(view),
    });
    assert.equal(notices.at(-1).revision, 2);
    assert.equal(session.reviewTimeMs(notices.at(-1), snapshotAt), 1200);
    stream.dispatchEvent(new Event("open"));
    stream.review(reviewData(3, Date.now() + 6000));
    const current = await session.review("play", 200);
    assert.equal(current.revision, 3);
    assert.equal(notices.at(-1).revision, 3);
    const key = new URL(stream.url, "https://studio.test").searchParams.get(
      "reviewKey",
    );
    assert.equal(sent.headers["X-Studio-Review-Key"], key);
    assert.notEqual(key, session.clientId);
    assert.deepEqual(JSON.parse(sent.body), {
      clientId: session.clientId,
      action: "play",
      timeMs: 200,
    });

    const beforeReconnect = notices.length;
    stream.dispatchEvent(new Event("error"));
    stream.dispatchEvent(new Event("open"));
    stream.review(reviewData(3, Date.now() + 6000));
    assert.equal(notices.length, beforeReconnect + 1);
    stream.review(reviewData(0, Date.now(), "replacement-epoch"));
    assert.equal(notices.at(-1), null);

    const previousStream = stream;
    session.setName("Lee");
    assert.notEqual(stream, previousStream);
    // Make-before-break: previous stream stays open until replacement stream opens
    assert.equal(previousStream.readyState, TestEvents.OPEN);
    stream.dispatchEvent(new Event("open"));
    assert.equal(previousStream.readyState, 2);
    const renamedParams = new URL(stream.url, "https://studio.test").searchParams;
    assert.equal(renamedParams.get("client"), session.clientId);
    assert.equal(renamedParams.get("reviewKey"), key);
    assert.equal(renamedParams.get("name"), "Lee");
  } finally {
    session?.close();
    globalThis.fetch = originalFetch;
    if (OriginalEvents) globalThis.EventSource = OriginalEvents;
    else delete globalThis.EventSource;
  }
});

test(
  "renaming a live participant updates room presence and Watch Together leaderName without write routes for viewers",
  { timeout: 5000 },
  async (t) => {
    const { room, server } = await temporaryRoom(t);
    const viewerGrant = await invite(room, server, "viewer");
    const viewerHeaders = guestHeader(viewerGrant);
    const leaderStop = new AbortController();
    const leaderRenamedStop = new AbortController();
    const viewerStop = new AbortController();
    const viewerRenamedStop = new AbortController();
    t.after(() => {
      leaderStop.abort();
      leaderRenamedStop.abort();
      viewerStop.abort();
      viewerRenamedStop.abort();
    });

    const leader = await reviewEvents(room, reviewLeader, leaderKey, {
      signal: leaderStop.signal,
      name: "Dana",
    });
    const viewer = await reviewEvents(room, reviewFollower, followerKey, {
      headers: viewerHeaders,
      signal: viewerStop.signal,
    });
    await leader.nextEvent("presence", ({ peers }) =>
      peers.some((person) => person.id === reviewFollower),
    );
    const started = await controlReview(room, reviewLeader, leaderKey, "start", 900);
    assert.equal(started.status, 200);
    assert.equal(
      (await viewer.nextReview(({ review }) => Boolean(review))).review.leaderName,
      "Dana",
    );

    // Leader renames live via reconnecting /events with the same clientId and reviewKey
    const leaderRenamed = await reviewEvents(room, reviewLeader, leaderKey, {
      signal: leaderRenamedStop.signal,
      name: "Dana Rivera",
    });
    leaderStop.abort();
    const updatedReview = await viewer.nextReview(
      ({ review }) => review?.leaderName === "Dana Rivera",
    );
    assert.equal(updatedReview.review.leaderId, reviewLeader);
    assert.equal(updatedReview.review.timeMs, 900);

    // Guest viewer also renames via GET /events without needing any POST endpoint
    const viewerRenamed = await reviewEvents(room, reviewFollower, followerKey, {
      headers: viewerHeaders,
      signal: viewerRenamedStop.signal,
      name: "Lee",
    });
    viewerStop.abort();
    await viewerRenamed.nextEvent("presence");
    const presence = await leaderRenamed.nextEvent("presence", ({ peers }) =>
      peers.some((person) => person.id === reviewFollower && person.name === "Lee"),
    );
    assert.ok(
      presence.peers.some(
        (person) => person.id === reviewLeader && person.name === "Dana Rivera",
      ),
    );
  },
);
