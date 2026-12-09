const bundledVideo =
  /^\/media\/([a-zA-Z0-9][a-zA-Z0-9_.-]*\.(?:mov|mp4|webm))$/;
const uploadedVideo = /^\/api\/assets\/([a-f0-9-]{36}\.(?:mov|mp4|webm))$/;

export function previewManifest(src) {
  if (bundledVideo.test(src) || uploadedVideo.test(src)) {
    return "/api/media-preview?src=" + encodeURIComponent(src);
  }
}
