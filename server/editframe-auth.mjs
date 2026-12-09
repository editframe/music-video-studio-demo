import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";

const prefix = "/auth/editframe";
const flowCookie = "__Host-studio-sign-in";
const sessionCookie = "__Host-studio-session";
const guestCookie = "__Host-studio-guest";
const flowAge = 15 * 60;
const sessionAge = 2 * 60 * 60;
const guestAge = 24 * 60 * 60;
const grantToken = /^[A-Za-z0-9_-]{43}$/;
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const roomPattern = /^[a-f0-9]{32}$/;
const spaPathPattern =
  /^\/(?:studio(?:\/[a-zA-Z0-9][a-zA-Z0-9_-]{0,79})?|projects\/[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}|library|create(?:\/scratch)?)?$/;
const safeQueryKeys = new Set([
  "room",
  "project",
  "view",
  "t",
  "select",
  "tab",
  "mode",
  "bin",
  "dialog",
]);
const safeQueryValue = /^[a-zA-Z0-9_.:-]{1,96}$/;
const guestRoomPath =
  /^\/api\/rooms\/([a-f0-9]{32})(?:\/(events|update|review))?$/;
const uploadedMediaPath = /^\/api\/assets\/([a-f0-9-]{36}\.[a-z0-9]+)$/;
const bundledPath = /^\/(?:assets|media)\/[a-zA-Z0-9][a-zA-Z0-9_.-]{0,139}$/;
const editorSource =
  /^\/(?:src\/[a-zA-Z0-9_.-]+\.(?:mjs|css)|@vite\/client|node_modules\/(?:\.vite\/deps\/[a-zA-Z0-9_@.-]+\.(?:js|wasm)|vite\/dist\/client\/env\.mjs))$/;

function readOrigin(env, name) {
  const configured = env[name];
  const url = URL.parse(configured ?? "");
  const local =
    env.NODE_ENV !== "production" &&
    url?.protocol === "http:" &&
    (url.hostname === "localhost" ||
      url.hostname.endsWith(".localhost") ||
      url.hostname === "127.0.0.1" ||
      url.hostname === "[::1]");
  if (
    !url ||
    (!local && url.protocol !== "https:") ||
    configured !== url.origin
  ) {
    throw new Error(`${name} must be an HTTPS origin, without a path.`);
  }
  return url.origin;
}

function normalizeStudioRoute(raw, origin = "https://studio.internal") {
  if (typeof raw !== "string" || !raw.startsWith("/") || raw.startsWith("//"))
    return null;
  const url = URL.parse(raw, origin);
  if (!url || url.origin !== origin) return null;
  const pathname = url.pathname === "/" ? "/" : url.pathname.replace(/\/+$/, "");
  if (!spaPathPattern.test(pathname)) return null;
  const out = new URLSearchParams();
  for (const key of url.searchParams.keys()) {
    if (!safeQueryKeys.has(key)) continue;
    const values = url.searchParams.getAll(key);
    if (values.length !== 1) return null;
    const val = values[0];
    if (key === "room") {
      if (!roomPattern.test(val)) continue;
    } else if (!safeQueryValue.test(val)) {
      continue;
    }
    out.set(key, val);
  }
  const query = out.toString();
  return query ? `${pathname}?${query}` : pathname;
}

function destination(raw) {
  return normalizeStudioRoute(raw) ?? "/";
}

function askSignIn(path) {
  const returnTo = destination(path);
  return `${prefix}/login${returnTo === "/" ? "" : "?return_to=" + encodeURIComponent(returnTo)}`;
}

function studioPage(raw, origin) {
  return normalizeStudioRoute(raw, origin);
}

function cookie(name, value, age) {
  return `${name}=${value}; Path=/; Max-Age=${age}; HttpOnly; Secure; SameSite=Lax`;
}

function answer(res, status, { location, cookies, message, error } = {}) {
  const headers = {
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
  };
  if (location) headers.Location = location;
  if (cookies) headers["Set-Cookie"] = cookies;
  if (message) headers["Content-Type"] = "text/plain; charset=utf-8";
  if (error) headers["Content-Type"] = "application/json";
  res.writeHead(status, headers);
  res.end(error ? JSON.stringify({ error }) : message);
}

function parameter(url, key) {
  const values = url.searchParams.getAll(key);
  return values.length === 1 ? values[0] : "";
}

function randomToken() {
  return randomBytes(32).toString("base64url");
}

export function studioSession(req, res, guestSharing, jitPlayback = false) {
  const guest = req.guestAccess;
  const session = guest
    ? { access: guest.role, roomId: guest.roomId, jitPlayback }
    : { access: "account", guestSharing, jitPlayback };
  res.writeHead(200, {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
  });
  res.end(JSON.stringify(session));
}

export function createEditframeAuth(
  env = process.env,
  { guestLinks, hasRoomAsset } = {},
) {
  const mode = env.STUDIO_AUTH_MODE || "basic";
  if (mode === "basic") return null;
  if (mode !== "editframe") throw new Error("Unknown STUDIO_AUTH_MODE.");

  const issuer = readOrigin(env, "EDITFRAME_STUDIO_ORIGIN");
  const origin = readOrigin(env, "STUDIO_PUBLIC_ORIGIN");
  const development = env.NODE_ENV !== "production";
  const redirectURI = new URL(`${prefix}/callback`, origin).href;
  const orgId = env.EDITFRAME_STUDIO_ORG_ID?.toLowerCase();
  if (!uuid.test(orgId ?? ""))
    throw new Error("EDITFRAME_STUDIO_ORG_ID must be an organization UUID.");
  const secret = env.STUDIO_SESSION_SECRET ?? "";
  if (Buffer.byteLength(secret) < 32)
    throw new Error(
      "Set STUDIO_SESSION_SECRET to at least 32 bytes of random material.",
    );

  function digest(kind, payload) {
    return createHmac("sha256", secret).update(`${kind}.${payload}`).digest();
  }

  function signedCookie(name, data, age) {
    const payload = Buffer.from(
      JSON.stringify({ ...data, exp: Date.now() + age * 1000 }),
    ).toString("base64url");
    return cookie(
      name,
      `${payload}.${digest(name, payload).toString("base64url")}`,
      age,
    );
  }

  function readCookie(req, name) {
    const matches = (req.headers.cookie ?? "")
      .split(";")
      .map((entry) => entry.trim())
      .filter((entry) => entry.startsWith(name + "="));
    if (matches.length !== 1) return null;
    const [data, signature, trailing] = matches[0]
      .slice(name.length + 1)
      .split(".");
    if (
      !data ||
      data.length > 1024 ||
      trailing !== undefined ||
      !grantToken.test(signature ?? "")
    )
      return null;
    if (
      !timingSafeEqual(digest(name, data), Buffer.from(signature, "base64url"))
    )
      return null;
    try {
      const value = JSON.parse(Buffer.from(data, "base64url").toString("utf8"));
      return Number.isSafeInteger(value.exp) && value.exp > Date.now()
        ? value
        : null;
    } catch {
      return null;
    }
  }

  function login(res, url) {
    const state = randomToken();
    const verifier = randomToken();
    const to = destination(parameter(url, "return_to"));
    const authorization = new URL("/studio/connect", issuer);
    authorization.searchParams.set("state", state);
    authorization.searchParams.set(
      "code_challenge",
      createHash("sha256").update(verifier).digest("base64url"),
    );
    answer(res, 302, {
      location: authorization.href,
      cookies: [signedCookie(flowCookie, { state, verifier, to }, flowAge)],
    });
  }

  async function finish(req, res, url) {
    const clear = [cookie(flowCookie, "", 0)];
    const state = parameter(url, "state");
    const code = parameter(url, "code");
    const flow = readCookie(req, flowCookie);
    if (
      !grantToken.test(state) ||
      !grantToken.test(code) ||
      flow?.state !== state
    ) {
      answer(res, 400, {
        message:
          "This sign-in link is invalid or expired. Open Studio to try again.",
      });
      return;
    }
    let identity;
    try {
      const response = await fetch(new URL("/studio/exchange", issuer), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          code,
          code_verifier: flow.verifier,
          redirect_uri: redirectURI,
        }),
        redirect: "error",
        signal: AbortSignal.timeout(5000),
      });
      if (response.ok) identity = await response.json();
      else {
        await response.body?.cancel();
        if (response.status >= 500) throw new Error("Editframe is unavailable");
        answer(res, 401, {
          cookies: clear,
          message:
            "Editframe could not finish sign-in. Open Studio to try again.",
        });
        return;
      }
    } catch {
      answer(res, 502, {
        cookies: clear,
        message: "Editframe sign-in is temporarily unavailable.",
      });
      return;
    }
    if (
      typeof identity?.userId !== "string" ||
      !uuid.test(identity.userId) ||
      typeof identity.orgId !== "string" ||
      identity.orgId.toLowerCase() !== orgId
    ) {
      answer(res, 403, {
        cookies: clear,
        message: "This account does not have access to Studio.",
      });
      return;
    }
    answer(res, 303, {
      location: destination(flow.to),
      cookies: [
        ...clear,
        signedCookie(
          sessionCookie,
          { userId: identity.userId, orgId },
          sessionAge,
        ),
      ],
    });
  }

  async function resolveGuest(token) {
    if (!guestLinks || !grantToken.test(token ?? "")) return null;
    const grant = await guestLinks.resolve(token);
    if (
      grant?.token !== token ||
      !roomPattern.test(grant.roomId ?? "") ||
      (grant.role !== "viewer" && grant.role !== "editor")
    )
      return null;
    return grant;
  }

  async function redeemGuest(req, res, url, signedIn) {
    const match = /^\/guest\/([A-Za-z0-9_-]{43})$/.exec(url.pathname);
    if (req.method !== "GET") {
      answer(res, 405, { error: "Open the guest link in a browser." });
      return;
    }
    const grant = await resolveGuest(match?.[1]);
    if (!grant) {
      answer(res, 404, {
        error: "This guest link is invalid or has been revoked.",
      });
      return;
    }
    answer(res, 303, {
      location: `/?room=${grant.roomId}`,
      cookies: signedIn
        ? undefined
        : [signedCookie(guestCookie, { token: grant.token }, guestAge)],
    });
  }

  function guestStatic(path, method, grant) {
    if (
      typeof path !== "string" ||
      !path.startsWith("/") ||
      path.startsWith("//")
    )
      return false;
    if (method !== "GET" && method !== "HEAD") return false;
    const url = URL.parse(path, origin);
    if (url?.origin !== origin) return false;
    const normalizedPage = studioPage(path, origin);
    const isAllowedGuestPage =
      normalizedPage !== null &&
      url.pathname === "/" &&
      parameter(url, "room") === grant.roomId;
    return (
      isAllowedGuestPage ||
      bundledPath.test(url.pathname) ||
      (development && editorSource.test(url.pathname))
    );
  }

  async function guestAllowed(req, url, grant) {
    const { method } = req;
    if (guestStatic(req.url, method, grant)) return true;
    if (url.pathname === "/api/session") return method === "GET";
    const [, roomId, action] = guestRoomPath.exec(url.pathname) ?? [];
    if (roomId === grant.roomId) {
      if (method === "GET") return !action || action === "events";
      return (
        method === "POST" &&
        grant.role === "editor" &&
        (action === "update" || action === "review")
      );
    }
    const [, assetId] = uploadedMediaPath.exec(url.pathname) ?? [];
    return Boolean(
      assetId &&
      (method === "GET" || method === "HEAD") &&
      (await hasRoomAsset?.(grant.roomId, assetId)) &&
      (await resolveGuest(grant.token))?.roomId === grant.roomId,
    );
  }

  return async function authenticate(req, res) {
    const url = new URL(req.url, origin);
    const identity = readCookie(req, sessionCookie);
    const signedIn =
      identity?.orgId === orgId && uuid.test(identity.userId ?? "");
    if (url.pathname === "/guest" || url.pathname.startsWith("/guest/")) {
      await redeemGuest(req, res, url, signedIn);
    } else if (url.pathname === `${prefix}/login` && req.method === "GET") {
      login(res, url);
    } else if (url.pathname === `${prefix}/callback` && req.method === "GET") {
      await finish(req, res, url);
    } else if (url.pathname === `${prefix}/logout` && req.method === "POST") {
      if (
        req.headers.origin !== origin ||
        req.headers["sec-fetch-site"] === "cross-site"
      ) {
        answer(res, 403, { message: "Open Studio before signing out." });
      } else {
        answer(res, 204, {
          cookies: [
            cookie(flowCookie, "", 0),
            cookie(sessionCookie, "", 0),
            cookie(guestCookie, "", 0),
          ],
        });
      }
    } else if (url.pathname === `${prefix}/verify` && req.method === "GET") {
      const originalPath = req.headers["x-forwarded-uri"];
      const page = studioPage(originalPath, origin);
      const grant =
        !signedIn && (await resolveGuest(readCookie(req, guestCookie)?.token));
      if (signedIn) answer(res, 204);
      else if (
        grant &&
        guestStatic(originalPath, req.headers["x-forwarded-method"], grant)
      )
        answer(res, 204);
      else if (grant)
        answer(res, 403, {
          error: "This guest link only gives access to its shared room.",
        });
      else if (page) {
        answer(res, 302, { location: askSignIn(page) });
      } else answer(res, 401, { message: "Sign in to Studio to continue." });
    } else if (!signedIn) {
      const grant = await resolveGuest(readCookie(req, guestCookie)?.token);
      if (grant) {
        if (await guestAllowed(req, url, grant)) {
          req.guestAccess = grant;
          return false;
        }
        answer(res, 403, {
          error: "This guest link only gives access to its shared room.",
        });
        return true;
      }
      const page = studioPage(req.url, origin);
      if (page && ["GET", "HEAD"].includes(req.method)) {
        answer(res, 302, { location: askSignIn(page) });
      } else answer(res, 401, { error: "Sign in to Studio to continue." });
    } else {
      req.studioIdentity = { userId: identity.userId, orgId };
      return false;
    }
    return true;
  };
}
