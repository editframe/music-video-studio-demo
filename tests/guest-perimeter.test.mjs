import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";
import {
  createEditframeAuth,
  studioSession,
} from "../server/editframe-auth.mjs";

const activeRoom = "a".repeat(32);
const otherRoom = "b".repeat(32);
const roomAsset = randomUUID() + ".mp4";
const otherAsset = randomUUID() + ".mp4";
const roomFixture = "greenhouse-approach.mp4";
const viewerToken = randomBytes(32).toString("base64url");
const editorToken = randomBytes(32).toString("base64url");
const accountId = "11111111-1111-4111-8111-111111111111";
const organizationId = "22222222-2222-4222-8222-222222222222";

async function harness(t) {
  const grants = new Map([
    [viewerToken, { roomId: activeRoom, role: "viewer", token: viewerToken }],
    [editorToken, { roomId: activeRoom, role: "editor", token: editorToken }],
  ]);
  let authenticate;
  const server = createServer((req, res) => {
    if (req.url === "/studio/exchange") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ userId: accountId, orgId: organizationId }));
      return;
    }
    void authenticate(req, res)
      .then((handled) => {
        if (handled) return;
        if (req.url === "/api/session") {
          studioSession(req, res, true);
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(req.guestAccess ?? req.studioIdentity ?? null));
      })
      .catch((error) => {
        res.writeHead(500);
        res.end(error.message);
      });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  });
  const base = "http://127.0.0.1:" + server.address().port;
  authenticate = createEditframeAuth(
    {
      STUDIO_AUTH_MODE: "editframe",
      EDITFRAME_STUDIO_ORIGIN: base,
      STUDIO_PUBLIC_ORIGIN: base,
      EDITFRAME_STUDIO_ORG_ID: organizationId,
      STUDIO_SESSION_SECRET: "test-session-secret-not-used-on-a-server",
    },
    {
      guestLinks: { resolve: async (token) => grants.get(token) ?? null },
      hasRoomAsset: async (roomId, assetId) =>
        roomId === activeRoom && assetId === roomAsset,
    },
  );

  function request(path, options = {}) {
    return fetch(base + path, { redirect: "manual", ...options });
  }
  return { request, grants };
}

function session(response) {
  assert.equal(response.status, 303);
  assert.equal(response.headers.get("location"), "/?room=" + activeRoom);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("referrer-policy"), "no-referrer");
  const [cookie] = response.headers.getSetCookie();
  assert.match(
    cookie,
    /^__Host-.*; Path=\/; .*HttpOnly; Secure; SameSite=Lax$/,
  );
  return cookie.split(";")[0];
}

test("a guest link grants only the selected room, its media, and its role's actions", async (t) => {
  const { request, grants } = await harness(t);
  const invalid = await request(
    "/guest/" + randomBytes(32).toString("base64url"),
  );
  assert.equal(invalid.status, 404);
  assert.ok((await invalid.json()).error);
  const viewer = session(await request("/guest/" + viewerToken));
  const editor = session(await request("/guest/" + editorToken));
  const act = (path, cookie, method = "GET", headers = {}) =>
    request(path, { method, headers: { Cookie: cookie, ...headers } });
  const status = async (path, code, cookie, method, headers) =>
    assert.equal((await act(path, cookie, method, headers)).status, code, path);

  const details = await act("/api/session", viewer);
  assert.deepEqual(await details.json(), {
    access: "viewer",
    roomId: activeRoom,
    jitPlayback: false,
  });
  await status("/?room=" + activeRoom, 200, viewer, "HEAD");
  await status("/?room=" + otherRoom, 403, viewer);
  await status("/", 403, viewer);
  await status("/assets/index-C8Dq32Vn.js", 200, viewer);
  await status("/media/greenhouse-approach-strip.jpg", 200, viewer);
  await status("/.env", 403, viewer);
  await status("/artifacts/hosting/private/presenter-login.txt", 403, viewer);
  await status("/auth/editframe/verify", 204, viewer, "GET", {
    "X-Forwarded-Uri": "/?room=" + activeRoom,
    "X-Forwarded-Method": "GET",
  });
  await status("/auth/editframe/verify", 403, viewer, "GET", {
    "X-Forwarded-Uri": "/?room=" + otherRoom,
    "X-Forwarded-Method": "GET",
  });
  await status("/api/rooms/" + activeRoom, 200, viewer);
  await status(
    "/api/rooms/" + activeRoom + "/events?client=preview",
    200,
    viewer,
  );
  await status("/api/rooms/" + activeRoom + "/links", 403, editor);
  await status("/api/rooms/" + activeRoom + "/update", 403, viewer, "POST");
  await status("/api/rooms/" + activeRoom + "/review", 403, viewer, "POST");
  const update = await act(
    "/api/rooms/" + activeRoom + "/update",
    editor,
    "POST",
  );
  assert.deepEqual(await update.json(), {
    role: "editor",
    roomId: activeRoom,
    token: editorToken,
  });
  await status("/api/rooms/" + activeRoom + "/review", 200, editor, "POST");
  await status("/api/rooms/" + otherRoom, 403, editor);
  await status("/api/rooms/" + otherRoom + "/update", 403, editor, "POST");
  await status("/api/assets/" + roomAsset, 200, viewer, "HEAD");
  await status("/api/assets/" + otherAsset, 403, editor);
  await status("/media/" + roomFixture, 200, viewer, "HEAD");
  await status(
    "/api/media-preview?src=" + encodeURIComponent("/api/assets/" + roomAsset),
    403,
    viewer,
  );
  await status(
    "/api/media-preview?src=" + encodeURIComponent("/api/assets/" + roomAsset),
    403,
    editor,
  );
  for (const path of [
    "/api/rooms",
    "/api/assets",
    "/api/assistant",
    "/api/generations",
    "/api/renders",
  ]) {
    await status(path, 403, editor, "POST");
  }
  await status("/api/renders?projectId=other", 403, viewer);
  await status("/api/assistant", 403, viewer);
  await status("/api/rooms/" + activeRoom, 401, viewer + "; " + viewer);
  grants.delete(viewerToken);
  await status("/api/rooms/" + activeRoom, 401, viewer);
  await status("/api/assets/" + roomAsset, 401, viewer);
  await status("/guest/" + viewerToken, 404, editor);
});

test("an account retains its access when opening a room guest link", async (t) => {
  const { request } = await harness(t);
  const guest = session(await request("/guest/" + viewerToken));
  const login = await request("/auth/editframe/login");
  const state = new URL(login.headers.get("location")).searchParams.get(
    "state",
  );
  const [flow] = login.headers
    .getSetCookie()
    .map((cookie) => cookie.split(";")[0]);
  const callback = await request(
    "/auth/editframe/callback?code=" + editorToken + "&state=" + state,
    {
      headers: { Cookie: [flow, guest].join("; ") },
    },
  );
  assert.equal(callback.status, 303);
  const account = callback.headers
    .getSetCookie()
    .find((cookie) => cookie.startsWith("__Host-studio-session="))
    .split(";")[0];
  const headers = { Cookie: [account, guest].join("; ") };
  const redeem = await request("/guest/" + viewerToken, { headers });
  assert.equal(redeem.status, 303);
  assert.equal(redeem.headers.getSetCookie().length, 0);
  const details = await request("/api/session", { headers });
  assert.deepEqual(await details.json(), {
    access: "account",
    guestSharing: true,
    jitPlayback: false,
  });
  assert.equal(
    (await request("/api/rooms/" + otherRoom, { headers })).status,
    200,
  );
});
