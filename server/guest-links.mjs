import { randomBytes } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { resolve as resolvePath } from "node:path";

const roles = ["viewer", "editor"];
const roomIdPattern = /^[a-f0-9]{32}$/;
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;

export function isGuestRole(role) {
  return roles.includes(role);
}

function validToken(token) {
  return (
    typeof token === "string" &&
    tokenPattern.test(token) &&
    Buffer.from(token, "base64url").toString("base64url") === token
  );
}

function indexGrants(grants) {
  if (!Array.isArray(grants)) throw new Error("Invalid guest link store.");
  const byRoom = new Map();
  const byToken = new Map();
  for (const { roomId, role, token, createdAt } of grants) {
    if (
      typeof roomId !== "string" ||
      !roomIdPattern.test(roomId) ||
      !isGuestRole(role) ||
      !validToken(token) ||
      !Number.isFinite(Date.parse(createdAt)) ||
      byRoom.get(roomId)?.[role] ||
      byToken.has(token)
    ) {
      throw new Error("Invalid guest link store.");
    }
    const grant = { roomId, role, token, createdAt };
    const room = byRoom.get(roomId) ?? {};
    room[role] = grant;
    byRoom.set(roomId, room);
    byToken.set(token, grant);
  }
  return { byRoom, byToken };
}

function publicLinks(state, roomId) {
  const room = state.byRoom.get(roomId);
  return Object.fromEntries(
    roles.map((role) => {
      const grant = room?.[role];
      return [
        role,
        grant
          ? { role, url: "/guest/" + grant.token, createdAt: grant.createdAt }
          : null,
      ];
    }),
  );
}

export function createGuestLinks({ dataDir }) {
  const folder = resolvePath(dataDir, "guest-links");
  const file = resolvePath(folder, "links.json");
  let state;
  let loading;
  let writes = Promise.resolve();

  async function load() {
    if (state) return state;
    loading ??= readFile(file, "utf8").then(
      (contents) => indexGrants(JSON.parse(contents)),
      (error) => {
        if (error.code === "ENOENT") return indexGrants([]);
        throw error;
      },
    );
    try {
      return (state = await loading);
    } finally {
      loading = undefined;
    }
  }

  async function save(next) {
    await mkdir(folder, { recursive: true, mode: 0o700 });
    const temporary = file + "." + randomBytes(8).toString("hex") + ".tmp";
    try {
      await writeFile(temporary, JSON.stringify([...next.byToken.values()]), {
        flag: "wx",
        mode: 0o600,
        flush: true,
      });
      await rename(temporary, file);
    } finally {
      await rm(temporary, { force: true });
    }
  }

  function change(roomId, role, replace) {
    if (!roomIdPattern.test(roomId) || !isGuestRole(role)) {
      throw new Error("Invalid guest link scope.");
    }
    const result = writes.then(async () => {
      const current = await load();
      const revokedToken = current.byRoom.get(roomId)?.[role]?.token;
      if (!replace && !revokedToken)
        return { links: publicLinks(current, roomId) };
      const grants = [...current.byToken.values()].filter(
        ({ token }) => token !== revokedToken,
      );
      if (replace) {
        grants.push({
          roomId,
          role,
          token: randomBytes(32).toString("base64url"),
          createdAt: new Date().toISOString(),
        });
      }
      const next = indexGrants(grants);
      await save(next);
      state = next;
      return { links: publicLinks(next, roomId), revokedToken };
    });
    writes = result.catch(() => {});
    return result;
  }

  return {
    async resolve(token) {
      if (!validToken(token)) return null;
      const grant = (await load()).byToken.get(token);
      return grant
        ? { roomId: grant.roomId, role: grant.role, token: grant.token }
        : null;
    },
    async list(roomId) {
      return publicLinks(await load(), roomId);
    },
    replace(roomId, role) {
      return change(roomId, role, true);
    },
    revoke(roomId, role) {
      return change(roomId, role, false);
    },
  };
}
