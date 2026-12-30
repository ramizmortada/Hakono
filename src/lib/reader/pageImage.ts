/**
 * Convert a rendered PDF page to a downscaled JPEG encoded as base64 (no data
 * URL prefix), sized for a vision model. Rendering stays local; only this
 * string is sent when the user runs AI cleanup on a page.
 */
export function imageDataToJpegBase64(
  imageData: ImageData,
  maxSide = 1600,
  quality = 0.85,
): string {
  const { width, height } = imageData;
  if (width < 1 || height < 1) {
    throw new Error("The rendered page image is empty.");
  }
  const scale = Math.min(1, maxSide / Math.max(width, height));
  const targetW = Math.max(1, Math.round(width * scale));
  const targetH = Math.max(1, Math.round(height * scale));

  const source = document.createElement("canvas");
  source.width = width;
  source.height = height;
  const sourceCtx = source.getContext("2d");
  if (!sourceCtx) throw new Error("Could not prepare the page image.");
  sourceCtx.putImageData(imageData, 0, 0);

  let canvas = source;
  if (targetW !== width || targetH !== height) {
    const scaled = document.createElement("canvas");
    scaled.width = targetW;
    scaled.height = targetH;
    const scaledCtx = scaled.getContext("2d");
    if (!scaledCtx) throw new Error("Could not prepare the page image.");
    scaledCtx.imageSmoothingEnabled = true;
    scaledCtx.imageSmoothingQuality = "high";
    scaledCtx.drawImage(source, 0, 0, targetW, targetH);
    canvas = scaled;
  }

  const url = canvas.toDataURL("image/jpeg", quality);
  const comma = url.indexOf(",");
  if (comma === -1) throw new Error("Could not encode the page image.");
  return url.slice(comma + 1);
}
