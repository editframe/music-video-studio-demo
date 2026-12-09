import {
  importRoomUpdate,
  readRoomState,
  validateRoomState,
  writeRoomState,
} from "./room-document.mjs";

const roomId = /^[a-f0-9]{32}$/;
const decode = (data) =>
  Uint8Array.from(atob(data), (value) => value.charCodeAt(0));

async function failure(response, fallback) {
  try {
    const { error } = await response.json();
    return typeof error === "string" && error.length <= 200 ? error : fallback;
  } catch {
    return fallback;
  }
}

export async function createRoom(state) {
  const response = await fetch("/api/rooms", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(validateRoomState(state)),
  });
  if (!response.ok)
    throw new Error(
      await failure(response, "The studio could not start sharing."),
    );
  const { id } = await response.json();
  if (!roomId.test(id ?? ""))
    throw new Error("The studio did not return a room link.");
  return id;
}

export async function connectRoom(
  id,
  {
    name,
    onState = () => {},
    onPresence = () => {},
    onStatus = () => {},
    onReview = () => {},
  } = {},
) {
  if (!roomId.test(id ?? "")) throw new Error("This room link is invalid.");
  const path = "/api/rooms/" + id;
  onStatus("connecting");
  // Keep the CRDT runtime off the local editing path until somebody shares.
  const openedAt = Date.now();
  const [{ response, receivedAt }, { LoroDoc, UndoManager }] =
    await Promise.all([
      fetch(path, { cache: "no-store" }).then((response) => ({
        response,
        receivedAt: Date.now(),
      })),
      import("loro-crdt/base64"),
    ]);
  if (!response.ok)
    throw new Error(
      await failure(response, "The studio could not open this room."),
    );
  const doc = new LoroDoc();
  let initial;
  try {
    initial = await response.json();
    importRoomUpdate(doc, decode(initial.snapshot));
  } catch {
    doc.free();
    throw new Error("This room's saved project could not be opened.");
  }
  const undoManager = new UndoManager(doc, {
    mergeInterval: 0,
    maxUndoSteps: 60,
  });
  let latest = readRoomState(doc);
  let closed = false;
  let stopped = false;
  let publishing;
  let timer;
  let backoff = 700;
  let status = "connecting";
  const pending = [];
  const request = new AbortController();
  const peer = crypto.randomUUID();
  const reviewKey = crypto.randomUUID();
  let activeName =
    typeof name === "string" ? name.trim().slice(0, 80) : "";
  let events;
  let retiringEvents = null;
  let reviewEpoch;
  let revision = -1;
  let latestReview = null;
  let serverOffsetMs = 0;
  let hasOpened = false;
  let resyncReview = false;
  let reviewTail = Promise.resolve();

  function openStream(currentName) {
    const query = new URLSearchParams({ client: peer, reviewKey });
    if (currentName) query.set("name", currentName);
    const stream = new EventSource(path + "/events?" + query);
    stream.addEventListener("open", () => {
      if (retiringEvents) {
        retiringEvents.close();
        retiringEvents = null;
      }
      if (stopped || closed || stream !== events) return;
      resyncReview = hasOpened;
      hasOpened = true;
      if (!timer) setStatus("connected");
      void flush();
    });
    stream.addEventListener("error", () => {
      if (stopped || closed || stream !== events) return;
      setStatus("reconnecting");
    });
    stream.addEventListener("access-revoked", () => {
      if (closed || stream !== events) return;
      stopped = true;
      stream.close();
      request.abort();
      setStatus(
        "revoked",
        "This guest link was revoked. Ask the host for a new link.",
      );
    });
    stream.addEventListener("document", (event) => {
      if (closed || stream !== events) return;
      try {
        const count = doc.opCount();
        importRoomUpdate(doc, decode(JSON.parse(event.data).update));
        if (doc.opCount() !== count) {
          latest = readRoomState(doc);
          onState(latest);
        }
      } catch {
        stop(
          "This room update could not be read. Reopen the room link to reconnect.",
        );
      }
    });
    stream.addEventListener("presence", (event) => {
      if (closed || stream !== events) return;
      const { peers } = JSON.parse(event.data);
      onPresence(peers);
    });
    stream.addEventListener("review", (event) => {
      if (closed || stream !== events) return;
      readReview(JSON.parse(event.data), {
        stream: true,
        resync: resyncReview,
      });
      resyncReview = false;
    });
    return stream;
  }

  events = openStream(activeName);

  function readReview(
    payload,
    { stream = false, resync = false, roundTrip } = {},
  ) {
    const {
      review,
      reviewEpoch: epoch,
      reviewRevision: nextRevision,
      serverTimeMs,
    } = payload;
    if (
      typeof epoch !== "string" ||
      !Number.isSafeInteger(nextRevision) ||
      (review !== null && (!review || review.revision !== nextRevision))
    )
      return;
    const newEpoch = reviewEpoch !== epoch;
    if (newEpoch && reviewEpoch && !stream) return;
    if (!newEpoch && nextRevision < revision) return;
    if (roundTrip && Number.isFinite(serverTimeMs)) {
      serverOffsetMs = serverTimeMs - (roundTrip[0] + roundTrip[1]) / 2;
    } else if (stream && newEpoch && Number.isFinite(serverTimeMs)) {
      serverOffsetMs = serverTimeMs - Date.now();
    }
    const changed = newEpoch || nextRevision !== revision || resync;
    reviewEpoch = epoch;
    revision = nextRevision;
    latestReview = review;
    if (changed) onReview(review);
  }

  function setStatus(next, detail) {
    if (closed || (next === status && !detail)) return;
    status = next;
    onStatus(next, detail ? { message: detail } : undefined);
  }

  function stop(message) {
    stopped = true;
    setStatus("error", message);
  }

  function retry() {
    if (closed || stopped || timer) return;
    setStatus("reconnecting");
    timer = setTimeout(() => {
      timer = undefined;
      void flush();
    }, backoff);
    backoff = Math.min(backoff * 2, 5000);
  }

  async function publishPending() {
    try {
      while (pending.length && !closed && !stopped) {
        const result = await fetch(path + "/update", {
          method: "POST",
          headers: { "Content-Type": "application/octet-stream" },
          body: pending[0],
          signal: request.signal,
        });
        if (!result.ok) {
          if (result.status === 429 || result.status >= 500) retry();
          else
            stop(
              await failure(
                result,
                "A local change could not be synced to the room.",
              ),
            );
          return;
        }
        pending.shift();
        backoff = 700;
      }
      if (events.readyState === EventSource.OPEN && !timer)
        setStatus("connected");
    } catch {
      retry();
    }
  }

  function flush() {
    if (publishing) return publishing;
    if (closed || stopped || !pending.length) return Promise.resolve();
    publishing = publishPending().finally(() => {
      publishing = undefined;
    });
    return publishing;
  }

  function queue(version, notify) {
    latest = readRoomState(doc);
    pending.push(doc.export({ mode: "update", from: version }));
    if (notify) onState(latest);
    void flush();
  }

  function changeHistory(action) {
    if (closed || stopped) return false;
    const version = doc.version();
    const changed = undoManager[action]();
    if (changed) {
      doc.commit({ origin: "room-history" });
      queue(version, true);
    }
    version.free();
    return changed;
  }

  // Stream listeners are attached inside openStream(activeName).

  async function controlPlayback(action, timeMs) {
    if (closed || stopped)
      throw new Error("Reconnect to the room before reviewing.");
    if (action === "start") {
      await flush();
      if (pending.length)
        throw new Error(
          "Wait for your project changes to sync, then start the review.",
        );
    }
    const sentAt = Date.now();
    const response = await fetch(path + "/review", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Studio-Review-Key": reviewKey,
      },
      body: JSON.stringify({ clientId: peer, action, timeMs }),
      signal: request.signal,
    });
    const receivedAt = Date.now();
    if (!response.ok)
      throw new Error(
        await failure(response, "The room playback could not be changed."),
      );
    const payload = await response.json();
    if (!closed) readReview(payload, { roundTrip: [sentAt, receivedAt] });
    return latestReview;
  }

  const session = {
    id,
    clientId: peer,
    review(action, timeMs) {
      const next = reviewTail.then(() => controlPlayback(action, timeMs));
      reviewTail = next.catch(() => {});
      return next;
    },
    reviewTimeMs(review, now = Date.now()) {
      if (!review) return 0;
      const { startMs, endMs } = latest.project.range;
      const elapsed = review.playing
        ? Math.max(0, now + serverOffsetMs - review.updatedAt)
        : 0;
      return Math.min(endMs - startMs, review.timeMs + elapsed);
    },
    publish(next, previous = latest) {
      if (closed || stopped) return false;
      const version = doc.version();
      const count = doc.opCount();
      try {
        writeRoomState(doc, next, previous);
        if (doc.opCount() !== count) queue(version, false);
        return true;
      } catch (error) {
        setStatus(
          "error",
          error.message.startsWith("Invalid shared ")
            ? error.message
            : "The project change could not be shared.",
        );
        return false;
      } finally {
        version.free();
      }
    },
    canUndo: () => !closed && !stopped && undoManager.canUndo(),
    canRedo: () => !closed && !stopped && undoManager.canRedo(),
    undo: () => changeHistory("undo"),
    redo: () => changeHistory("redo"),
    setName(nextName) {
      if (closed || stopped) return false;
      const normalized =
        typeof nextName === "string" ? nextName.trim().slice(0, 80) : "";
      if (normalized === activeName) return false;
      activeName = normalized;
      if (retiringEvents) retiringEvents.close();
      retiringEvents = events;
      events = openStream(activeName);
      return true;
    },
    close() {
      if (closed) return;
      closed = true;
      clearTimeout(timer);
      if (retiringEvents) {
        retiringEvents.close();
        retiringEvents = null;
      }
      events.close();
      request.abort();
      undoManager.free();
      doc.free();
    },
  };
  onState(latest);
  readReview(initial, { roundTrip: [openedAt, receivedAt] });
  return session;
}
