import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { createApiHandler } from "./server/api.mjs";
import {
  createEditframeAuth,
  studioSession,
} from "./server/editframe-auth.mjs";
import { createAssistantHandler } from "./server/gemini.mjs";
import { createGenerationHandler } from "./server/generation-jobs.mjs";
import { createGuestLinks } from "./server/guest-links.mjs";
import { createRoomHandler } from "./server/rooms.mjs";

const root = fileURLToPath(new URL(".", import.meta.url));
const server = createServer();
const dataDir = resolve(root, process.env.STUDIO_DATA_DIR || ".data");
const guestLinks =
  process.env.STUDIO_AUTH_MODE === "editframe"
    ? createGuestLinks({ dataDir })
    : null;
const rooms = createRoomHandler({ dataDir, guestLinks });
const authenticate = createEditframeAuth(process.env, {
  guestLinks,
  hasRoomAsset: rooms.hasAsset,
});
const dev =
  process.env.NODE_ENV === "production"
    ? null
    : await (
        await import("vite")
      ).createServer({
        root,
        appType: "spa",
        server: {
          middlewareMode: true,
          hmr: authenticate ? false : { server },
          ws: !authenticate,
        },
      });
const api = await createApiHandler({
  dataDir,
  assetRoot: resolve(root, "public"),
  apiKey: process.env.EDITFRAME_API_KEY || process.env.EDITFRAME_TOKEN,
  host: process.env.EDITFRAME_HOST,
  queueConcurrency: Number(process.env.EDITFRAME_QUEUE_CONCURRENCY || 2),
});
const assistant = createAssistantHandler({
  dataDir,
  resolveAudioTrack: api.resolveAudioTrack,
  apiKey:
    process.env.CREATIVE_API_KEY ||
    process.env.GEMINI_API_KEY ||
    process.env.GOOGLE_API_KEY,
  textModel: process.env.GEMINI_CHAT_MODEL,
  imageModel: process.env.GEMINI_IMAGE_MODEL,
  musicModel: process.env.GEMINI_MUSIC_MODEL,
  videoModel:
    process.env.CREATIVE_VIDEO_MODEL || process.env.GEMINI_VIDEO_MODEL,
});
const generations = createGenerationHandler({
  dataDir,
  generate: assistant.generation.run,
  enabled: assistant.generation.enabled,
  queueConcurrency: Number(process.env.CREATIVE_QUEUE_CONCURRENCY || 2),
});
server.on("request", async (req, res) => {
  try {
    const path = new URL(req.url, "http://localhost").pathname;
    if (await authenticate?.(req, res)) return;
    if (path === "/api/session" && req.method === "GET") {
      studioSession(
        req,
        res,
        Boolean(guestLinks),
        Boolean(req.studioIdentity) && api.jitPlayback,
      );
      return;
    }
    if (path === "/guest" || path.startsWith("/guest/")) {
      res.writeHead(404, {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer",
      });
      res.end(JSON.stringify({ error: "Guest links are disabled." }));
      return;
    }
    if (await rooms(req, res)) return;
    if (await generations(req, res)) return;
    if (await assistant(req, res)) return;
    if (await api(req, res)) return;
    if (dev) return dev.middlewares(req, res);
    res.writeHead(404);
    res.end();
  } catch (error) {
    console.error(error);
    if (res.headersSent) return res.destroy();
    res.writeHead(500, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({ error: "The studio could not finish that request." }),
    );
  }
});

const port = Number(process.env.PORT || 4340);
const host = process.env.STUDIO_HOST || "127.0.0.1";
server.listen(port, host, () =>
  console.log(`Music Video Studio listening on http://${host}:${port}`),
);
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, async () => {
    server.close();
    await rooms.close?.();
    server.closeAllConnections();
    await Promise.all([api.close(), generations.close(), dev?.close()]);
    process.exit();
  });
}
