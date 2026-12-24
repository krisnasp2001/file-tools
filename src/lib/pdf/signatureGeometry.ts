export interface InkBoundingBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface FittedRect {
  /** Horizontal offset inside the container box (same units as boxW) */
  x: number;
  /** Vertical offset inside the container box (symmetric top & bottom since centered) */
  y: number;
  /** Rendered image width inside the container box */
  width: number;
  /** Rendered image height inside the container box */
  height: number;
  /** CSS percentage helpers for 100% parity with PDF embedding */
  leftPct: number;
  topPct: number;
  widthPct: number;
  heightPct: number;
}

export interface TrimmedSignature {
  dataUrl: string;
  width: number;
  height: number;
}

export interface BoxRect {
  pdfX: number;
  pdfY: number;
  pdfW: number;
  pdfH: number;
}

/**
 * Shared fit ratio used by BOTH the HTML preview overlay and pdf-lib export
 * so the downloaded PDF matches the preview pixel-for-pixel.
 */
export const SIGNATURE_FIT_RATIO = 0.92;

/**
 * Finds the tight ink bounding box of non-transparent pixels in an RGBA buffer,
 * expanded by `paddingPx` on every side and clamped to the source dimensions.
 * Returns null if there are no visible pixels.
 */
export function computeInkBoundingBox(
  rgbaData: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  paddingPx = 4,
  alphaThreshold = 0
): InkBoundingBox | null {
  if (width <= 0 || height <= 0) return null;

  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < height; y++) {
    const rowOffset = y * width;
    for (let x = 0; x < width; x++) {
      if (rgbaData[(rowOffset + x) * 4 + 3] > alphaThreshold) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < minX || maxY < minY) return null;

  const pad = Math.max(0, Math.round(paddingPx));
  const x1 = Math.max(0, minX - pad);
  const y1 = Math.max(0, minY - pad);
  const x2 = Math.min(width, maxX + 1 + pad);
  const y2 = Math.min(height, maxY + 1 + pad);

  const cropW = x2 - x1;
  const cropH = y2 - y1;
  if (cropW <= 0 || cropH <= 0) return null;

  return { x: x1, y: y1, width: cropW, height: cropH };
}

/**
 * Computes a centered, aspect-ratio-preserving rectangle for an image of size
 * (imgW x imgH) inside a container box of size (boxW x boxH).
 *
 * Because the rectangle is centered both horizontally and vertically,
 * `y` is identical whether measured from the top edge (HTML/CSS) or from the
 * bottom edge (PDF coordinate system).
 */
export function computeFittedRect(
  boxW: number,
  boxH: number,
  imgW: number,
  imgH: number,
  fitRatio = SIGNATURE_FIT_RATIO
): FittedRect {
  if (boxW <= 0 || boxH <= 0 || imgW <= 0 || imgH <= 0) {
    return { x: 0, y: 0, width: 0, height: 0, leftPct: 0, topPct: 0, widthPct: 0, heightPct: 0 };
  }

  const maxW = boxW * fitRatio;
  const maxH = boxH * fitRatio;
  const imgRatio = imgW / imgH;
  const boxRatio = maxW / maxH;

  let drawW = maxW;
  let drawH = maxH;

  if (imgRatio > boxRatio) {
    drawH = drawW / imgRatio;
  } else {
    drawW = drawH * imgRatio;
  }

  const x = (boxW - drawW) / 2;
  const y = (boxH - drawH) / 2;

  return {
    x,
    y,
    width: drawW,
    height: drawH,
    leftPct: (x / boxW) * 100,
    topPct: (y / boxH) * 100,
    widthPct: (drawW / boxW) * 100,
    heightPct: (drawH / boxH) * 100,
  };
}

/**
 * Converts a CSS-pixel drag delta into PDF points and clamps the zone inside
 * the page boundaries.
 */
export function clampMovedZone(
  start: Pick<BoxRect, "pdfX" | "pdfY">,
  size: Pick<BoxRect, "pdfW" | "pdfH">,
  deltaCssX: number,
  deltaCssY: number,
  pageW: number,
  pageH: number,
  rectW: number,
  rectH: number
): Pick<BoxRect, "pdfX" | "pdfY"> {
  if (rectW <= 0 || rectH <= 0) {
    return { pdfX: start.pdfX, pdfY: start.pdfY };
  }
  const scaleX = pageW / rectW;
  const scaleY = pageH / rectH;
  const dxPts = deltaCssX * scaleX;
  const dyPts = -deltaCssY * scaleY; // PDF Y increases upward

  return {
    pdfX: Math.max(0, Math.min(start.pdfX + dxPts, pageW - size.pdfW)),
    pdfY: Math.max(0, Math.min(start.pdfY + dyPts, pageH - size.pdfH)),
  };
}

/**
 * Converts a CSS-pixel bottom-right resize delta into PDF points while keeping
 * the top-left corner anchored and clamping within page boundaries.
 */
export function clampResizedZone(
  start: BoxRect,
  deltaCssX: number,
  deltaCssY: number,
  pageW: number,
  pageH: number,
  rectW: number,
  rectH: number,
  minW = 40,
  minH = 20
): BoxRect {
  if (rectW <= 0 || rectH <= 0) return start;
  const scaleX = pageW / rectW;
  const scaleY = pageH / rectH;
  const dxPts = deltaCssX * scaleX;
  const dyPts = deltaCssY * scaleY;

  const maxW = Math.max(minW, pageW - start.pdfX);
  const newW = Math.max(minW, Math.min(start.pdfW + dxPts, maxW));

  const topY = start.pdfY + start.pdfH; // Anchored top edge in PDF coordinates
  const maxH = Math.max(minH, topY);
  const newH = Math.max(minH, Math.min(start.pdfH + dyPts, maxH));
  const newY = topY - newH;

  return {
    pdfX: start.pdfX,
    pdfY: Math.max(0, Math.min(newY, pageH - newH)),
    pdfW: newW,
    pdfH: newH,
  };
}

/**
 * Trims an HTMLCanvasElement tightly around its non-transparent ink pixels and
 * returns the trimmed PNG data URL alongside its natural pixel dimensions.
 */
export function trimSignatureCanvas(
  sourceCanvas: HTMLCanvasElement,
  paddingPx = 8
): TrimmedSignature | null {
  const ctx = sourceCanvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;

  const w = sourceCanvas.width;
  const h = sourceCanvas.height;
  if (w <= 0 || h <= 0) return null;

  const imageData = ctx.getImageData(0, 0, w, h);
  const bbox = computeInkBoundingBox(imageData.data, w, h, paddingPx);
  if (!bbox) return null;

  const tempCanvas = document.createElement("canvas");
  tempCanvas.width = bbox.width;
  tempCanvas.height = bbox.height;
  const tempCtx = tempCanvas.getContext("2d");
  if (!tempCtx) return null;

  tempCtx.putImageData(
    ctx.getImageData(bbox.x, bbox.y, bbox.width, bbox.height),
    0,
    0
  );

  return {
    dataUrl: tempCanvas.toDataURL("image/png"),
    width: bbox.width,
    height: bbox.height,
  };
}
