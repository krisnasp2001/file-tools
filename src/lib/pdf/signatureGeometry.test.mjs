import test from "node:test";
import assert from "node:assert/strict";

// Mirror pure functions from signatureGeometry.ts for Node native test runner
function computeInkBoundingBox(rgbaData, width, height, paddingPx = 4, alphaThreshold = 0) {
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

function computeFittedRect(boxW, boxH, imgW, imgH, fitRatio = 0.92) {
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

function clampMovedZone(start, size, deltaCssX, deltaCssY, pageW, pageH, rectW, rectH) {
  if (rectW <= 0 || rectH <= 0) return { pdfX: start.pdfX, pdfY: start.pdfY };
  const scaleX = pageW / rectW;
  const scaleY = pageH / rectH;
  const dxPts = deltaCssX * scaleX;
  const dyPts = -deltaCssY * scaleY;
  return {
    pdfX: Math.max(0, Math.min(start.pdfX + dxPts, pageW - size.pdfW)),
    pdfY: Math.max(0, Math.min(start.pdfY + dyPts, pageH - size.pdfH)),
  };
}

function clampResizedZone(start, deltaCssX, deltaCssY, pageW, pageH, rectW, rectH, minW = 40, minH = 20) {
  if (rectW <= 0 || rectH <= 0) return start;
  const scaleX = pageW / rectW;
  const scaleY = pageH / rectH;
  const dxPts = deltaCssX * scaleX;
  const dyPts = deltaCssY * scaleY;

  const maxW = Math.max(minW, pageW - start.pdfX);
  const newW = Math.max(minW, Math.min(start.pdfW + dxPts, maxW));

  const topY = start.pdfY + start.pdfH;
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

test("computeInkBoundingBox: returns null on empty canvas", () => {
  const rgba = new Uint8ClampedArray(20 * 10 * 4);
  assert.equal(computeInkBoundingBox(rgba, 20, 10, 2), null);
});

test("computeInkBoundingBox: trims off-center ink tightly with padding", () => {
  const w = 100;
  const h = 50;
  const rgba = new Uint8ClampedArray(w * h * 4);
  // Draw pixels from (60, 20) to (80, 35)
  for (let y = 20; y <= 35; y++) {
    for (let x = 60; x <= 80; x++) {
      rgba[(y * w + x) * 4 + 3] = 255;
    }
  }
  const bbox = computeInkBoundingBox(rgba, w, h, 4);
  assert.deepEqual(bbox, { x: 56, y: 16, width: 29, height: 24 });
});

test("computeFittedRect: centers wide signature preserving aspect ratio", () => {
  const rect = computeFittedRect(200, 100, 400, 100, 0.92);
  // maxW = 184, maxH = 92; imgRatio = 4 > boxRatio = 2 -> drawW = 184, drawH = 46
  assert.ok(Math.abs(rect.width - 184) < 1e-6);
  assert.ok(Math.abs(rect.height - 46) < 1e-6);
  assert.ok(Math.abs(rect.x - 8) < 1e-6);
  assert.ok(Math.abs(rect.y - 27) < 1e-6);
  assert.ok(Math.abs(rect.leftPct - 4) < 1e-6);
  assert.ok(Math.abs(rect.topPct - 27) < 1e-6);
});

test("computeFittedRect: centers tall signature preserving aspect ratio", () => {
  const rect = computeFittedRect(200, 100, 50, 100, 0.92);
  // maxW = 184, maxH = 92; imgRatio = 0.5 < boxRatio = 2 -> drawH = 92, drawW = 46
  assert.ok(Math.abs(rect.height - 92) < 1e-6);
  assert.ok(Math.abs(rect.width - 46) < 1e-6);
  assert.ok(Math.abs(rect.x - 77) < 1e-6);
  assert.ok(Math.abs(rect.y - 4) < 1e-6);
});

test("clampMovedZone: converts CSS pixels to PDF points accurately (multiplies by scale)", () => {
  // Page is 600pt wide, rendered at 300px wide -> scale = 2 pt/px
  // Dragging 50px right and 20px down -> +100pt X, -40pt Y
  const moved = clampMovedZone(
    { pdfX: 100, pdfY: 200 },
    { pdfW: 120, pdfH: 50 },
    50,
    20,
    600,
    800,
    300,
    400
  );
  assert.deepEqual(moved, { pdfX: 200, pdfY: 160 });
});

test("clampResizedZone: keeps top-left anchored and clamps to page edges", () => {
  // Top edge is pdfY + pdfH = 250. Growing height by 40pt lowers pdfY to 160.
  const resized = clampResizedZone(
    { pdfX: 100, pdfY: 200, pdfW: 100, pdfH: 50 },
    25, // +50pt width at scale 2
    20, // +40pt height at scale 2
    600,
    800,
    300,
    400
  );
  assert.deepEqual(resized, { pdfX: 100, pdfY: 160, pdfW: 150, pdfH: 90 });
  assert.equal(resized.pdfY + resized.pdfH, 250);

  // Shrinking below minH should NOT shift the top edge
  const shrunk = clampResizedZone(
    { pdfX: 100, pdfY: 200, pdfW: 100, pdfH: 50 },
    -100,
    -100,
    600,
    800,
    300,
    400,
    40,
    20
  );
  assert.deepEqual(shrunk, { pdfX: 100, pdfY: 230, pdfW: 40, pdfH: 20 });
  assert.equal(shrunk.pdfY + shrunk.pdfH, 250);
});
