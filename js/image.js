// image.js
// Shrinks photos before we send or store them.

const MAX_UPLOAD_SIDE = 1568;      // the AI gains nothing from bigger images
const MAX_BASE64_CHARS = 1_000_000; // keep the upload under 1 MB
const THUMB_SIDE = 160;

/**
 * Loads a photo file and returns:
 *  - base64: JPEG under 1 MB as base64 (for the AI)
 *  - thumbnail: a small JPEG data URL (for the history list)
 *  - preview: a medium JPEG data URL (shown while loading and on the result)
 */
export async function preparePhoto(file) {
  const img = await loadImage(file);

  let side = MAX_UPLOAD_SIDE;
  let base64 = null;
  // Try lower quality first, then smaller sizes, until it fits.
  for (let round = 0; round < 6 && !base64; round++) {
    const canvas = drawScaled(img, side);
    for (const quality of [0.8, 0.65, 0.5, 0.35]) {
      const b64 = canvas.toDataURL("image/jpeg", quality).split(",")[1];
      if (b64.length <= MAX_BASE64_CHARS) { base64 = b64; break; }
    }
    side = Math.round(side * 0.75);
  }
  if (!base64) throw new Error("This photo couldn't be compressed. Try another one.");

  return {
    base64,
    thumbnail: drawScaled(img, THUMB_SIDE).toDataURL("image/jpeg", 0.7),
    preview: drawScaled(img, 600).toDataURL("image/jpeg", 0.75),
  };
}

/** Reads the file into an <img>. Browsers apply the photo's rotation automatically. */
function loadImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("That file isn't a photo the app can open.")); };
    img.src = url;
  });
}

/** Draws the image onto a canvas whose longest side is at most `maxSide`. */
function drawScaled(img, maxSide) {
  const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#fff"; // JPEG has no transparency
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  return canvas;
}
