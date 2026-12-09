import { randomBytes } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { LoroDoc } from "loro-crdt";
import {
  importRoomUpdate,
  readRoomState,
  writeRoomState,
} from "../src/room-document.mjs";
import { isLayerId } from "../src/layers.mjs";
import { createGuestLinks, isGuestRole } from "./guest-links.mjs";

const route =
  /^\/api\/rooms(?:\/([a-f0-9]{32})(?:\/(events|update|review|links))?)?$/;
const roomIdPattern = /^[a-f0-9]{32}$/;
const rowIdPattern = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,149}$/;
const clientId =
  /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const updateLimit = 192 * 1024;
const reviewLimit = 1024;
const snapshotLimit = 2 * 1024 * 1024;
const reviewActions = new Set(["start", "play", "pause", "seek", "end"]);
const guestRootFields = {
  project: new Set(["title", "range", "format", "direction", "sceneOrder"]),
  look: new Set([
    "template",
    "accent",
    "lyrics",
    "title",
    "lyricPosition",
    "overlay",
  ]),
};
const guestRowFields = {
  scenes: new Set([
    "deleted",
    "assetId",
    "name",
    "motion",
    "sourceStartMs",
    "durationMs",
  ]),
  lyrics: new Set(["deleted", "timing", "text", "words"]),
  layers: new Set([
    "enabled",
    "color",
    "position",
    "x",
    "y",
    "scale",
    "startMs",
    "endMs",
  ]),
};

function guestOperationAllowed({ container, content }, assets) {
  const { type, key, value } = content;
  if (type !== "insert" && type !== "delete") return false;
  const root = /^cid:root-(project|look|scenes|lyrics|layers):Map$/.exec(
    container,
  );
  if (root) {
    const [, name] = root;
    if (Object.hasOwn(guestRootFields, name))
      return guestRootFields[name].has(key);
    const validId = name === "layers" ? isLayerId(key) : rowIdPattern.test(key);
    // Loro registers mergeable map rows with a binary marker in the parent map.
    return (
      validId &&
      (type === "delete" ||
        (typeof value === "string" && value.startsWith("🦜:binary:")))
    );
  }
  const row = /^cid:root-🤝:\$(scenes|lyrics|layers)>([^>]+):Map$/u.exec(
    container,
  );
  if (!row) return false;
  const [, name, id] = row;
  if (!(name === "layers" ? isLayerId(id) : rowIdPattern.test(id)))
    return false;
  if (!guestRowFields[name].has(key)) return false;
  return (
    name !== "scenes" ||
    key !== "assetId" ||
    type === "delete" ||
    (typeof value === "string" &&
      Object.hasOwn(assets, value) &&
      ["image", "video"].includes(assets[value].kind))
  );
}

function verifyGuestOperations(doc, version, room) {
  // Projection can hide overwritten edits and deleted rows. Check the operations
  // themselves so unapproved media references never enter shared history.
  const { changes } = doc.exportJsonUpdates(version);
  if (
    !changes.every(({ ops }) =>
      ops.every((op) => guestOperationAllowed(op, room.state.assets)),
    )
  ) {
    throw new RoomError(
      403,
      "Guest editors can change the cut using existing room media.",
    );
  }
}

class RoomError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function json(res, status, payload) {
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
  });
  res.end(JSON.stringify(payload));
}

function originAllowed(req) {
  if (req.headers["sec-fetch-site"] === "cross-site") return false;
  const source = req.headers.origin;
  if (!source) return true;
  try {
    const origin = new URL(source);
    return (
      ["http:", "https:"].includes(origin.protocol) &&
      origin.host === req.headers.host
    );
  } catch {
    return false;
  }
}

async function body(req, type, limit = updateLimit) {
  if (req.headers["content-type"]?.split(";")[0] !== type) {
    throw new RoomError(415, "Send the supported room message type.");
  }
  if (Number(req.headers["content-length"]) > limit) {
    throw new RoomError(413, "This room message is too large.");
  }
  let length = 0;
  const parts = [];
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    length += chunk.length;
    if (length > limit) {
      req.resume();
      throw new RoomError(413, "This room message is too large.");
    }
    parts.push(chunk);
  }
  return Buffer.concat(parts, length);
}

const base64 = (bytes) => Buffer.from(bytes).toString("base64");
const event = (name, data) =>
  "event: " + name + "\ndata: " + JSON.stringify(data) + "\n\n";

function snapshotEvent(room) {
  return event("document", { update: base64(room.snapshot) });
}

function presenceEvent(room) {
  return event("presence", {
    peers: [...room.clients.keys()]
      .sort()
      .map((id) => ({ id, name: room.clients.get(id).name })),
  });
}

function reviewSnapshot(room) {
  return {
    review: room.review,
    reviewRevision: room.reviewRevision,
    reviewEpoch: room.reviewEpoch,
    serverTimeMs: Date.now(),
  };
}

function reviewEvent(room) {
  return event("review", reviewSnapshot(room));
}

function duration(room) {
  const { startMs, endMs } = room.state.project.range;
  return endMs - startMs;
}

function reviewTime(review, now, max) {
  const elapsed = review.playing ? Math.max(0, now - review.updatedAt) : 0;
  return Math.min(max, review.timeMs + elapsed);
}

function scheduleReviewEnd(room) {
  const review = room.review;
  if (!review?.playing) return;
  const now = Date.now();
  const remaining = duration(room) - reviewTime(review, now, duration(room));
  room.reviewTimer = setTimeout(
    () => {
      if (room.review !== review) return;
      const now = Date.now();
      const end = duration(room);
      if (reviewTime(review, now, end) < end) scheduleReviewEnd(room);
      else setReview(room, { ...review, playing: false, timeMs: end }, now);
    },
    Math.max(1, remaining),
  );
  room.reviewTimer.unref();
}

function setReview(room, state, now = Date.now()) {
  clearTimeout(room.reviewTimer);
  room.reviewRevision += 1;
  room.review = state
    ? { ...state, updatedAt: now, revision: room.reviewRevision }
    : null;
  scheduleReviewEnd(room);
  broadcast(room, reviewEvent(room));
}

function resizeReview(room, previousDuration) {
  if (!room.review || previousDuration === duration(room)) return;
  const now = Date.now();
  const current = reviewTime(room.review, now, previousDuration);
  const timeMs = Math.min(current, duration(room));
  setReview(
    room,
    {
      ...room.review,
      timeMs,
      playing:
        room.review.playing &&
        current < previousDuration &&
        timeMs < duration(room),
    },
    now,
  );
}

function send(client, message) {
  if (client.response.destroyed || client.response.writableEnded) return;
  if (client.blockedAt) {
    client.dirty = true;
    return;
  }
  if (!client.response.write(message)) client.blockedAt = Date.now();
}

function broadcast(room, message) {
  for (const client of room.clients.values()) send(client, message);
}

function subscribe(res, room, peerId, name, reviewKey, guest) {
  if (!room.clients.has(peerId) && room.clients.size >= 25) {
    throw new RoomError(429, "This room has too many connected editors.");
  }
  const previous = room.clients.get(peerId);
  if (reviewKey && !clientId.test(reviewKey)) {
    throw new RoomError(400, "Send a valid review key.");
  }
  if (
    previous &&
    (previous.reviewKey !== reviewKey || previous.guestToken !== guest?.token)
  ) {
    throw new RoomError(409, "This editor is already connected.");
  }
  const clean = name
    ?.replace(/[\p{C}<>]+/gu, "")
    .trim()
    .replace(/\s+/g, " ");
  const label = clean
    ? [...clean].slice(0, 36).join("")
    : (guest?.role === "viewer" ? "Viewer " : "Editor ") +
      peerId.slice(0, 4).toUpperCase();
  const client = {
    response: res,
    blockedAt: 0,
    dirty: false,
    name: label,
    reviewKey,
    guestToken: guest?.token,
  };
  room.clients.set(peerId, client);
  // EventSource may reconnect before the server notices the old socket closed.
  previous?.response.destroy();
  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    "X-Accel-Buffering": "no",
    "Referrer-Policy": "no-referrer",
  });
  send(client, "retry: 1200\n\n" + snapshotEvent(room) + reviewEvent(room));
  broadcast(room, presenceEvent(room));
  if (room.review?.leaderId === peerId && room.review.leaderName !== label) {
    const now = Date.now();
    setReview(
      room,
      {
        ...room.review,
        leaderName: label,
        timeMs: reviewTime(room.review, now, duration(room)),
      },
      now,
    );
  }
  const heartbeat = setInterval(() => {
    if (client.blockedAt && Date.now() - client.blockedAt > 45000) {
      res.destroy();
    } else if (!client.blockedAt) send(client, ": heartbeat\n\n");
  }, 12000);
  heartbeat.unref();
  res.on("drain", () => {
    client.blockedAt = 0;
    if (!client.dirty) return;
    client.dirty = false;
    send(client, snapshotEvent(room) + presenceEvent(room) + reviewEvent(room));
  });
  res.on("close", () => {
    clearInterval(heartbeat);
    if (room.clients.get(peerId) !== client) return;
    room.clients.delete(peerId);
    if (room.review?.leaderId === peerId) setReview(room, null);
    broadcast(room, presenceEvent(room));
  });
}

function closeRevokedStreams(room, token) {
  if (!token) return;
  let disconnected = false;
  for (const [peerId, client] of room.clients) {
    if (client.guestToken !== token) continue;
    room.clients.delete(peerId);
    disconnected = true;
    if (client.blockedAt) client.response.destroy();
    else
      client.response.end(
        event("access-revoked", { reason: "Guest access ended." }),
      );
  }
  if (room.review && !room.clients.has(room.review.leaderId))
    setReview(room, null);
  if (disconnected) broadcast(room, presenceEvent(room));
}

function serializeRoom(room, task) {
  const result = room.tail.then(task);
  room.tail = result.catch(() => {});
  return result;
}

function roomFrom(bytes) {
  const doc = new LoroDoc();
  try {
    importRoomUpdate(doc, bytes);
    return {
      state: readRoomState(doc),
      snapshot: bytes,
      opCount: doc.opCount(),
      clients: new Map(),
      tail: Promise.resolve(),
      requests: 0,
      review: null,
      reviewRevision: 0,
      reviewEpoch: randomBytes(12).toString("hex"),
      reviewTimer: undefined,
    };
  } finally {
    doc.free();
  }
}

export function createRoomHandler({
  dataDir,
  guestLinks = createGuestLinks({ dataDir }),
}) {
  const folder = resolve(dataDir, "rooms");
  const rooms = new Map();

  function retain(id, pending) {
    // Active connections hold their room. Limit memory held by idle snapshots.
    if (rooms.size >= 64) {
      for (const [cachedId, cached] of rooms) {
        if (
          cached.value &&
          cached.value.clients.size === 0 &&
          !cached.value.requests
        ) {
          rooms.delete(cachedId);
          break;
        }
      }
    }
    const cached = { pending, value: null };
    rooms.set(id, cached);
    pending.then(
      (value) => {
        cached.value = value;
      },
      () => {
        if (rooms.get(id) === cached) rooms.delete(id);
      },
    );
    return pending;
  }

  function getRoom(id) {
    return (
      rooms.get(id)?.pending ??
      retain(
        id,
        (async () => {
          try {
            return roomFrom(await readFile(resolve(folder, id + ".loro")));
          } catch (error) {
            if (error.code === "ENOENT")
              throw new RoomError(404, "This room link no longer exists.");
            throw error;
          }
        })(),
      )
    );
  }

  async function requireGuestGrant(id, req) {
    if (!req.guestAccess) return;
    const { token, role } = req.guestAccess;
    const active = await guestLinks.resolve(token);
    if (!active || active.roomId !== id || active.role !== role)
      throw new RoomError(403, "This guest link no longer grants room access.");
    return active;
  }

  async function linkAction(id, parsed, req, res, room) {
    if (req.method === "GET") {
      json(res, 200, { links: await guestLinks.list(id) });
      return;
    }
    let role;
    if (req.method === "POST") {
      const bytes = await body(req, "application/json", reviewLimit);
      try {
        role = JSON.parse(bytes.toString("utf8"))?.role;
      } catch {
        throw new RoomError(400, "Choose Viewer or Editor access.");
      }
    } else if (req.method === "DELETE") {
      role = parsed.searchParams.get("role");
    } else {
      throw new RoomError(405, "This room does not support that action.");
    }
    if (!isGuestRole(role))
      throw new RoomError(400, "Choose Viewer or Editor access.");
    await serializeRoom(room, async () => {
      const result = await (req.method === "POST"
        ? guestLinks.replace(id, role)
        : guestLinks.revoke(id, role));
      closeRevokedStreams(room, result.revokedToken);
      json(res, 200, { links: result.links });
    });
  }

  async function save(id, bytes) {
    const file = resolve(folder, id + ".loro");
    const temporary = file + "." + randomBytes(8).toString("hex") + ".tmp";
    await mkdir(folder, { recursive: true, mode: 0o700 });
    try {
      await writeFile(temporary, bytes, {
        flag: "wx",
        mode: 0o600,
        flush: true,
      });
      await rename(temporary, file);
    } finally {
      await rm(temporary, { force: true });
    }
  }

  async function create(req, res) {
    const bytes = await body(req, "application/json");
    const doc = new LoroDoc();
    let snapshot;
    try {
      writeRoomState(doc, JSON.parse(bytes.toString("utf8")));
      snapshot = doc.export({ mode: "snapshot" });
    } catch (error) {
      const safe = error.message.startsWith("Invalid shared ");
      throw new RoomError(
        400,
        safe ? error.message : "Send a valid project to start sharing.",
      );
    } finally {
      doc.free();
    }
    if (snapshot.byteLength > snapshotLimit)
      throw new RoomError(413, "This room document is too large.");
    const id = randomBytes(16).toString("hex");
    await save(id, snapshot);
    await retain(id, Promise.resolve(roomFrom(snapshot)));
    json(res, 201, { id });
  }

  async function update(id, req, res, room) {
    const bytes = await body(req, "application/octet-stream");
    await serializeRoom(room, async () => {
      const guest = await requireGuestGrant(id, req);
      const candidate = new LoroDoc();
      let version;
      try {
        try {
          importRoomUpdate(candidate, room.snapshot);
          if (guest) version = candidate.version();
          importRoomUpdate(candidate, bytes);
        } catch {
          throw new RoomError(400, "This room update could not be merged.");
        }
        if (candidate.opCount() === room.opCount) return;
        if (guest) verifyGuestOperations(candidate, version, room);
        let state;
        try {
          state = readRoomState(candidate);
          if (state.project.id !== room.state.project.id)
            throw new Error("Project identity changed.");
        } catch {
          throw new RoomError(
            400,
            "This room update contains invalid project or media data.",
          );
        }
        const snapshot = candidate.export({ mode: "snapshot" });
        if (
          snapshot.byteLength > snapshotLimit ||
          candidate.opCount() > 50000
        ) {
          throw new RoomError(413, "This room’s saved edit history is full.");
        }
        const committed = guest
          ? candidate.export({ mode: "update", from: version })
          : bytes;
        await save(id, snapshot);
        const previousDuration = duration(room);
        room.snapshot = snapshot;
        room.state = state;
        room.opCount = candidate.opCount();
        broadcast(room, event("document", { update: base64(committed) }));
        resizeReview(room, previousDuration);
      } finally {
        version?.free();
        candidate.free();
      }
    });
    res.writeHead(204, { "Cache-Control": "no-store" }).end();
  }

  async function changeReview(id, req, res, room) {
    const bytes = await body(req, "application/json", reviewLimit);
    let command;
    try {
      command = JSON.parse(bytes.toString("utf8"));
    } catch {
      throw new RoomError(400, "Send a valid playback command.");
    }
    const { action, clientId: peer, timeMs } = command ?? {};
    if (
      !reviewActions.has(action) ||
      !clientId.test(peer ?? "") ||
      (action === "seek" && timeMs === undefined)
    ) {
      throw new RoomError(400, "Send a valid playback command.");
    }

    await serializeRoom(room, async () => {
      const guest = await requireGuestGrant(id, req);
      const client = room.clients.get(peer);
      if (
        !client?.reviewKey ||
        client.guestToken !== guest?.token ||
        client.reviewKey !== req.headers["x-studio-review-key"]
      ) {
        throw new RoomError(
          403,
          "Connect to the room before controlling review playback.",
        );
      }
      const end = duration(room);
      if (
        timeMs !== undefined &&
        (!Number.isFinite(timeMs) || timeMs < 0 || timeMs > end)
      ) {
        throw new RoomError(400, "Choose a playback time inside the excerpt.");
      }
      const now = Date.now();
      const requestedTime = timeMs === undefined ? null : Math.round(timeMs);
      const review = room.review;
      if (action === "start") {
        if (review?.leaderId === peer) return;
        if (review)
          throw new RoomError(
            409,
            "Another editor is already leading the review.",
          );
        setReview(
          room,
          {
            leaderId: peer,
            leaderName: client.name,
            playing: false,
            timeMs: requestedTime ?? 0,
          },
          now,
        );
        return;
      }
      if (!review)
        throw new RoomError(409, "Start a review before controlling playback.");
      if (review.leaderId !== peer)
        throw new RoomError(
          403,
          "Only the review leader can control playback.",
        );
      if (action === "end") {
        setReview(room, null, now);
        return;
      }

      const projected = reviewTime(review, now, end);
      let nextTime = requestedTime ?? projected;
      if (action === "play" && nextTime === end) nextTime = 0;
      const playing =
        action === "play" ||
        (action === "seek" &&
          review.playing &&
          projected < end &&
          nextTime < end);
      setReview(room, { ...review, timeMs: nextTime, playing }, now);
    });
    json(res, 200, reviewSnapshot(room));
  }

  async function handleRoom(req, res) {
    const parsed = new URL(req.url, "http://localhost");
    if (!parsed.pathname.startsWith("/api/rooms")) return false;
    const match = route.exec(parsed.pathname);
    if (!match) {
      json(res, 404, { error: "This room link no longer exists." });
      return true;
    }
    const [, id, action] = match;
    let openedRoom;
    try {
      if (!originAllowed(req))
        throw new RoomError(403, "Use the room link on this studio.");
      const guest = req.guestAccess;
      if (guest && (guest.roomId !== id || !isGuestRole(guest.role)))
        throw new RoomError(
          403,
          "This guest link only opens its invited room.",
        );
      if (action === "links" && (guest || !req.studioIdentity))
        throw new RoomError(
          guest ? 403 : 401,
          "Sign in to manage guest links.",
        );
      if (guest?.role === "viewer" && req.method !== "GET")
        throw new RoomError(403, "This guest link has view-only access.");
      if (!id && req.method === "POST") {
        await create(req, res);
        return true;
      }
      if (!id) throw new RoomError(405, "Create a room with a project.");
      const room = await getRoom(id);
      openedRoom = room;
      // Pending requests and active streams pin their room in the cache.
      room.requests += 1;
      if (action === "links") {
        await linkAction(id, parsed, req, res, room);
      } else if (action === "events" && req.method === "GET") {
        const peer = parsed.searchParams.get("client");
        if (!clientId.test(peer ?? ""))
          throw new RoomError(400, "Send a valid editor ID.");
        const join = async () => {
          const active = await requireGuestGrant(id, req);
          subscribe(
            res,
            room,
            peer,
            parsed.searchParams.get("name"),
            parsed.searchParams.get("reviewKey"),
            active,
          );
        };
        if (guest) await serializeRoom(room, join);
        else await join();
      } else if (!action && req.method === "GET") {
        const read = async () => {
          await requireGuestGrant(id, req);
          json(res, 200, {
            snapshot: base64(room.snapshot),
            ...reviewSnapshot(room),
          });
        };
        if (guest) await serializeRoom(room, read);
        else await read();
      } else if (action === "update" && req.method === "POST") {
        await update(id, req, res, room);
      } else if (action === "review" && req.method === "POST") {
        await changeReview(id, req, res, room);
      } else {
        throw new RoomError(405, "This room does not support that action.");
      }
    } catch (error) {
      if (res.headersSent) res.destroy();
      else
        json(res, error instanceof RoomError ? error.status : 500, {
          error:
            error instanceof RoomError
              ? error.message
              : "The room could not be saved or opened.",
        });
    } finally {
      if (openedRoom) openedRoom.requests -= 1;
    }
    return true;
  }

  handleRoom.canReadAsset = async (roomId, assetId) => {
    if (typeof roomId !== "string" || !roomIdPattern.test(roomId)) return false;
    try {
      const { state } = await getRoom(roomId);
      return (
        Object.hasOwn(state.assets, assetId) &&
        state.assets[assetId].src === "/api/assets/" + assetId
      );
    } catch (error) {
      if (error instanceof RoomError && error.status === 404) return false;
      throw error;
    }
  };
  handleRoom.hasAsset = handleRoom.canReadAsset;

  return handleRoom;
}
