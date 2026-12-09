import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createHash } from "node:crypto";
import { createServer as createHttpServer } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";

async function listen(server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return "http://127.0.0.1:" + server.address().port;
}

async function runStudio(t, env = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), "studio-hosting-"));
  const reservation = createServer();
  const base = await listen(reservation);
  await new Promise((done) => reservation.close(done));
  const child = spawn(process.execPath, ["server.mjs"], {
    env: {
      ...process.env,
      NODE_ENV: "production",
      STUDIO_HOST: "127.0.0.1",
      STUDIO_DATA_DIR: dataDir,
      STUDIO_AUTH_MODE: "basic",
      PORT: new URL(base).port,
      ...env,
      ...(env.STUDIO_AUTH_MODE === "editframe" && {
        STUDIO_PUBLIC_ORIGIN: base,
      }),
    },
    stdio: ["ignore", "pipe", "inherit"],
  });
  const exited = once(child, "exit");
  const lines = createInterface({ input: child.stdout });
  t.after(async () => {
    lines.close();
    child.kill("SIGTERM");
    await exited;
    await rm(dataDir, { recursive: true, force: true });
  });
  const started = await Promise.race([
    new Promise((resolve) =>
      lines.on("line", (line) => {
        if (line.startsWith("Music Video Studio listening on")) resolve(true);
      }),
    ),
    exited.then(() => false),
  ]);
  assert.ok(started);
  return base;
}

test(
  "production serves the API without exposing the development server",
  { timeout: 15000 },
  async (t) => {
    const base = await runStudio(t);
    assert.equal((await fetch(base + "/api/config")).status, 200);
    for (const path of [
      "/",
      "/src/app.mjs",
      "/@vite/client",
      "/package.json",
    ]) {
      assert.equal((await fetch(base + path)).status, 404, path);
    }
  },
);

test(
  "Editframe accounts preserve room links and protect Studio requests",
  { timeout: 15000 },
  async (t) => {
    const orgId = "09a75905-0164-4b3b-912b-00f7dcd03240";
    const userId = "79e3f31c-2c21-416f-949f-575e54e6848d";
    const room = "/?room=" + "a".repeat(32);
    const code = Buffer.alloc(32, 8).toString("base64url");
    const signedOut = () => [401, { error: "invalid_grant" }];
    let exchanged = 0;
    let validateExchange = signedOut;
    const issuer = createHttpServer(async (req, res) => {
      const pieces = [];
      for await (const chunk of req) pieces.push(chunk);
      exchanged++;
      const [status, payload] = validateExchange(
        req,
        JSON.parse(Buffer.concat(pieces)),
      );
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(payload));
    });
    const issuerOrigin = await listen(issuer);
    t.after(() => new Promise((resolve) => issuer.close(resolve)));
    const base = await runStudio(t, {
      NODE_ENV: "development",
      STUDIO_AUTH_MODE: "editframe",
      EDITFRAME_STUDIO_ORIGIN: issuerOrigin,
      EDITFRAME_STUDIO_ORG_ID: orgId,
      STUDIO_SESSION_SECRET: "x".repeat(48),
    });
    const get = (path, options) =>
      fetch(base + path, { redirect: "manual", ...options });
    const cookies = (response) =>
      response.headers.getSetCookie().map((cookie) => cookie.split(";")[0]);
    const status = async (path, expected, options) =>
      assert.equal((await get(path, options)).status, expected, path);
    await status("/api/config", 401);
    await status("/media/greenhouse-reveal.mp4", 401);
    await status("/api/config", 401, {
      headers: { "X-Forwarded-User": userId, "X-Studio-Org": orgId },
    });
    const landing = await get(room);
    assert.equal(landing.status, 302);
    const loginPath = landing.headers.get("location");
    assert.equal(new URL(loginPath, base).searchParams.get("return_to"), room);
    const login = await get(loginPath);
    const authorize = new URL(login.headers.get("location"));
    assert.equal(authorize.origin, issuerOrigin);
    assert.equal(authorize.pathname, "/studio/connect");
    const state = authorize.searchParams.get("state");
    assert.match(state, /^[a-zA-Z0-9_-]{43}$/);
    const stateCookie = cookies(login)[0];
    assert.match(
      login.headers.getSetCookie()[0],
      /^__Host-.*; Path=\/; .*HttpOnly; Secure; SameSite=Lax/,
    );
    const callback =
      "/auth/editframe/callback?code=" + code + "&state=" + state;
    await status(callback, 400);
    await status(callback + "&state=" + state, 400, {
      headers: { Cookie: stateCookie },
    });
    await status(callback, 400, {
      headers: { Cookie: stateCookie + "; " + stateCookie },
    });
    assert.equal(exchanged, 0);

    validateExchange = (req, input) => {
      assert.equal(req.method, "POST");
      assert.equal(req.url, "/studio/exchange");
      assert.equal(req.headers.cookie, undefined);
      assert.equal(input.code, code);
      assert.equal(input.redirect_uri, base + "/auth/editframe/callback");
      assert.equal(
        createHash("sha256").update(input.code_verifier).digest("base64url"),
        authorize.searchParams.get("code_challenge"),
      );
      return [200, { userId, orgId }];
    };
    const success = await get(callback, { headers: { Cookie: stateCookie } });
    assert.equal(success.status, 303);
    assert.equal(success.headers.get("location"), room);
    assert.equal(success.headers.get("cache-control"), "no-store");
    const session = cookies(success).find((cookie) => !cookie.endsWith("="));
    assert.ok(session);
    await status("/api/config", 200, { headers: { Cookie: session } });
    await status("/auth/editframe/verify", 204, {
      headers: { Cookie: session },
    });
    await status("/api/config", 401, {
      headers: { Cookie: session + "; " + session },
    });
    await status("/api/config", 401, { headers: { Cookie: session + "a" } });
    await status("/auth/editframe/logout", 403, {
      method: "POST",
      headers: { Origin: issuerOrigin, Cookie: session },
    });
    const logout = await get("/auth/editframe/logout", {
      method: "POST",
      headers: { Origin: base, Cookie: session },
    });
    assert.equal(logout.status, 204);
    assert.equal(
      logout.headers
        .getSetCookie()
        .every((cookie) => cookie.includes("Max-Age=0")),
      true,
    );

    validateExchange = signedOut;
    await status(callback, 401, { headers: { Cookie: stateCookie } });
    assert.equal(exchanged, 2);
    const foreign = await get(
      "/auth/editframe/login?return_to=" +
        encodeURIComponent("//elsewhere.example/"),
    );
    const freshState = new URL(
      foreign.headers.get("location"),
    ).searchParams.get("state");
    const freshCallback =
      "/auth/editframe/callback?code=" + code + "&state=" + freshState;
    const freshCookie = cookies(foreign)[0];
    validateExchange = () => [200, { userId, orgId: userId }];
    await status(freshCallback, 403, { headers: { Cookie: freshCookie } });
    validateExchange = () => [200, { userId, orgId }];
    const safeDestination = await get(freshCallback, {
      headers: { Cookie: freshCookie },
    });
    assert.equal(safeDestination.headers.get("location"), "/");

    // Deep-link studio route with allowed UI params survives login round-trip
    const deepLink =
      "/studio/the-last-greenhouse?t=14.2&select=scene%3A2&tab=ai&mode=video&evil=1";
    const expectedSafeLink =
      "/studio/the-last-greenhouse?t=14.2&select=scene%3A2&tab=ai&mode=video";
    const deepLanding = await get(deepLink);
    assert.equal(deepLanding.status, 302);
    const deepLoginPath = deepLanding.headers.get("location");
    assert.equal(
      new URL(deepLoginPath, base).searchParams.get("return_to"),
      expectedSafeLink,
    );
    const deepLogin = await get(deepLoginPath);
    const deepState = new URL(
      deepLogin.headers.get("location"),
    ).searchParams.get("state");
    const deepCookie = cookies(deepLogin)[0];
    const deepSuccess = await get(
      "/auth/editframe/callback?code=" + code + "&state=" + deepState,
      { headers: { Cookie: deepCookie } },
    );
    assert.equal(deepSuccess.status, 303);
    assert.equal(deepSuccess.headers.get("location"), expectedSafeLink);
    const deepSession = cookies(deepSuccess).find((c) => !c.endsWith("="));
    await status("/studio/the-last-greenhouse", 200, {
      headers: { Cookie: deepSession },
    });
    await status("/library", 200, { headers: { Cookie: deepSession } });
    await status("/create/scratch", 200, { headers: { Cookie: deepSession } });
  },
);
