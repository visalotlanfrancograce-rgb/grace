// Canvas containment shared by the ERD and class validators. A placed box that
// escapes the canvas renders clipped or invisible with a clean receipt, so both
// validators report it with the same diagnostic shape as
// 'layout/component-out-of-bounds' in the architecture validator: a named
// subject, per-side overflow evidence, and pixel-precise repairs.

const KIND_NAMES = { entity: 'Entity', type: 'Type' };

// Decimal coordinates add in binary floating point, so a box that ends exactly
// on the canvas edge can leave a residual of about 1e-13. Anything within this
// tolerance is flush, not an overflow.
const EDGE_TOLERANCE = 1e-6;

function boxIsFinite({ x, y, width, height }) {
  return [x, y, width, height].every(Number.isFinite);
}

function overflowAmount(excess) {
  return excess > EDGE_TOLERANCE ? excess : 0;
}

function overflowOf({ x, y, width, height }, viewBox) {
  return {
    left: overflowAmount(-x),
    top: overflowAmount(-y),
    right: overflowAmount(x + width - viewBox[0]),
    bottom: overflowAmount(y + height - viewBox[1]),
  };
}

function overflowsCanvas(overflow) {
  return overflow.left > 0 || overflow.top > 0 || overflow.right > 0 || overflow.bottom > 0;
}

function boundsEvidence(id, bounds, viewBox, overflow) {
  return {
    bounds: { id, x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height },
    viewBox: [...viewBox],
    overflow,
  };
}

function moveText(box, direction, amount) {
  return `move ${box.kind} "${box.id}" ${direction} by ${amount}px`;
}

// Moving by exactly the overflow lands the edge flush (x + (-x) is exact in
// IEEE 754). An automatic canvas is measured from the placed boxes, so moving
// inward re-measures it around the box and no shrink is needed. A fixed canvas
// only holds a box that fits inside it: an over-wide box can shrink its
// authored width, but an over-tall one cannot — ERD and class heights follow
// from rows and members — so that repair removes the authored viewBox instead.
function moveFix(direction, amount, box, canvas) {
  const move = moveText(box, direction, amount);
  if (!canvas.fixed) return move;
  const vertical = direction === 'down';
  const span = vertical ? box.height : box.width;
  const canvasSpan = vertical ? canvas.viewBox[1] : canvas.viewBox[0];
  if (span <= canvasSpan) return move;
  return vertical
    ? `${move}, and remove meta.viewBox so the canvas sizes itself around it`
    : `${move} and shrink its width by at least ${Math.ceil(span - canvasSpan)}px`;
}

// The smallest canvas that holds the whole drawing, sized the way the
// automatic canvas is sized: first the width that covers the box and the
// widest legend label, then the height that covers the content and the legend
// rows the renderer wraps at that width. The repaired box is measured where
// the move puts it, and the content bottom covers every placed box.
function coveringCanvas(box, canvas) {
  const first = Math.max(canvas.viewBox[0], Math.ceil(Math.max(0, box.x) + box.width));
  const extent = canvas.legendExtentAt(first);
  const width = Math.max(first, extent.minWidth);
  const band = extent.minWidth > first ? canvas.legendExtentAt(width).band : extent.band;
  const contentBottom = Math.max(canvas.contentBottom, Math.max(0, box.y) + box.height);
  const height = Math.max(canvas.viewBox[1], Math.ceil(contentBottom + canvas.margin + band));
  return [width, height];
}

// A box crossing both horizontal edges fits only a canvas at least as wide as
// the box. Moving it to the origin and growing the canvas keeps the authored
// width and its text, so that repair comes first and shrinking is the fallback.
function bothEdgesFix(box, canvas) {
  const [width, height] = coveringCanvas(box, canvas);
  const move = moveText(box, 'right', -box.x);
  return [
    `${move} and set meta.viewBox to at least [${width}, ${height}]`,
    `or ${move} and shrink its width by at least ${Math.ceil(box.width - canvas.viewBox[0])}px`,
  ];
}

// A box that overflows right or bottom but crosses neither pair of opposite
// edges is rescued by growing the canvas to cover it, legend included. The box
// is measured where the move repair puts it, so one application of both fixes
// leaves a renderable diagram.
function growFix(box, canvas, overflow) {
  const crossesWidth = overflow.left > 0 && overflow.right > 0;
  const crossesHeight = overflow.top > 0 && overflow.bottom > 0;
  const grows = (overflow.right > 0 || overflow.bottom > 0) && !crossesWidth && !crossesHeight;
  if (!grows) return [];
  return [`set meta.viewBox to at least [${coveringCanvas(box, canvas).join(', ')}]`];
}

function outOfBoundsFixes(box, canvas, overflow) {
  const bothHorizontal = overflow.left > 0 && overflow.right > 0;
  return [
    bothHorizontal && bothEdgesFix(box, canvas),
    overflow.left > 0 && !bothHorizontal && moveFix('right', overflow.left, box, canvas),
    overflow.top > 0 && moveFix('down', overflow.top, box, canvas),
    growFix(box, canvas, overflow),
  ].flat().filter(Boolean);
}

// The box carries only its geometry: a class diagram type has its own `kind`
// (class or interface), which must not override the repair's noun.
function repairBox(id, kind, { x, y, width, height }) {
  return { id, kind, x, y, width, height };
}

// Diagnostic for a placed box that escapes the canvas; null when the box is
// inside or cannot be measured (a placement error already names that case).
// `canvas` says whether the viewBox is authored (`fixed`), how far the content
// reaches (`contentBottom`), and the legend's height and minimum width at a
// given canvas width (`legendExtentAt(width)`).
export function outOfBoundsEntry(id, kind, diagramType, subjectKey, bounds, canvas) {
  if (!boxIsFinite(bounds)) return null;
  const overflow = overflowOf(bounds, canvas.viewBox);
  if (!overflowsCanvas(overflow)) return null;
  const box = repairBox(id, kind, bounds);
  return {
    code: 'layout/component-out-of-bounds',
    severity: 'error',
    message: `${KIND_NAMES[kind]} "${id}" falls outside the viewBox ${canvas.viewBox[0]}x${canvas.viewBox[1]} — adjust pos/size or set a larger meta.viewBox.`,
    subject: { diagramType, [subjectKey]: id },
    evidence: boundsEvidence(id, bounds, canvas.viewBox, overflow),
    supportedFixes: outOfBoundsFixes(box, canvas, overflow),
  };
}
