function videoEvent(video, event, signal) {
  return new Promise((resolve, reject) => {
    const controller = new AbortController();
    const options = { once: true, signal: controller.signal };
    const timeout = setTimeout(fail, 12000);
    function finish(callback) {
      clearTimeout(timeout);
      controller.abort();
      callback();
    }
    function fail() {
      finish(() => reject(new Error("This video could not be opened.")));
    }
    const abort = () => finish(() => reject(signal.reason));
    if (signal?.aborted) return abort();
    signal?.addEventListener("abort", abort, options);
    video.addEventListener(event, () => finish(resolve), options);
    video.addEventListener("error", fail, options);
  });
}

async function withVideo(src, event, visit, signal) {
  const video = document.createElement("video");
  video.muted = true;
  video.preload = event === "loadedmetadata" ? "metadata" : "auto";
  video.playsInline = true;
  const ready = videoEvent(video, event, signal);
  video.src = src;
  try {
    await ready;
    return await visit(video);
  } finally {
    video.removeAttribute("src");
    video.load();
  }
}

function parseIsoBoxes(view, start, end, targetType) {
  let offset = start;
  while (offset + 8 <= end) {
    let size = view.getUint32(offset);
    const type = String.fromCharCode(
      view.getUint8(offset + 4),
      view.getUint8(offset + 5),
      view.getUint8(offset + 6),
      view.getUint8(offset + 7),
    );
    let header = 8;
    if (size === 1) {
      if (offset + 16 > end) break;
      size = Number(view.getBigUint64(offset + 8));
      header = 16;
    } else if (size === 0) {
      size = end - offset;
    }
    if (size < header || offset + size > end) break;
    if (type === targetType) {
      return { offset, header, end: offset + size };
    }
    offset += size;
  }
  return null;
}

async function readIsoDuration(src) {
  const res = await fetch(src);
  if (!res.ok) throw new Error("This video could not be opened.");
  const buffer = await res.arrayBuffer();
  const view = new DataView(buffer);
  const moov = parseIsoBoxes(view, 0, view.byteLength, "moov");
  if (!moov) throw new Error("This video could not be opened.");
  const mvhd = parseIsoBoxes(view, moov.offset + moov.header, moov.end, "mvhd");
  if (!mvhd) throw new Error("This video has no readable duration.");
  const body = mvhd.offset + mvhd.header;
  if (body + 20 > mvhd.end) throw new Error("This video has no readable duration.");
  const version = view.getUint8(body);
  let timescale = 0;
  let duration = 0;
  if (version === 0) {
    timescale = view.getUint32(body + 12);
    duration = view.getUint32(body + 16);
  } else if (version === 1 && body + 32 <= mvhd.end) {
    timescale = view.getUint32(body + 20);
    duration = Number(view.getBigUint64(body + 24));
  }
  if (!timescale || !duration || !Number.isFinite(duration))
    throw new Error("This video has no readable duration.");
  return Math.round((duration / timescale) * 1000);
}

export async function readVideoDuration(src) {
  try {
    return await withVideo(src, "loadedmetadata", (video) => {
      if (!Number.isFinite(video.duration) || video.duration <= 0)
        throw new Error("This video has no readable duration.");
      return Math.round(video.duration * 1000);
    });
  } catch {
    return readIsoDuration(src);
  }
}

function drawFrame(context, video, x, width, height) {
  const widthScale = width / video.videoWidth;
  const heightScale = height / video.videoHeight;
  const scale = Math.max(widthScale, heightScale);
  const sourceWidth = width / scale;
  const sourceHeight = height / scale;
  context.drawImage(
    video,
    (video.videoWidth - sourceWidth) / 2,
    (video.videoHeight - sourceHeight) / 2,
    sourceWidth,
    sourceHeight,
    x,
    0,
    width,
    height,
  );
}

export async function readVideoThumbnails(src, { onPoster, signal } = {}) {
  return withVideo(
    src,
    "loadeddata",
    async (video) => {
      if (
        !Number.isFinite(video.duration) ||
        video.duration <= 0 ||
        !video.videoWidth ||
        !video.videoHeight
      )
        return null;
      const poster = document.createElement("canvas");
      const landscape = video.videoWidth > video.videoHeight;
      poster.width = landscape ? 320 : 180;
      poster.height = landscape ? 180 : 320;
      drawFrame(poster.getContext("2d"), video, 0, poster.width, poster.height);
      const posterSrc = poster.toDataURL("image/jpeg", 0.8);
      onPoster?.(posterSrc);

      const frames = [0, 0.25, 0.49, 0.73, 0.93];
      const strip = document.createElement("canvas");
      const frameWidth = 128;
      const frameHeight = 54;
      strip.width = frameWidth * frames.length;
      strip.height = frameHeight;
      const context = strip.getContext("2d");
      for (const [index, fraction] of frames.entries()) {
        if (index) {
          const seeked = videoEvent(video, "seeked", signal);
          video.currentTime = fraction * video.duration;
          await seeked;
        }
        drawFrame(context, video, index * frameWidth, frameWidth, frameHeight);
      }
      return { filmstripSrc: strip.toDataURL("image/jpeg", 0.76), posterSrc };
    },
    signal,
  );
}
