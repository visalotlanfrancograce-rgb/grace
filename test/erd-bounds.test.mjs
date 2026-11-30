import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const renderer = path.join(root, 'archify/renderers/erd/render-erd.mjs');

function render(diagram) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'archify-erd-bounds-'));
  const input = path.join(directory, 'candidate.er.json');
  const output = path.join(directory, 'candidate.html');
  fs.writeFileSync(input, JSON.stringify(diagram));
  const result = spawnSync(process.execPath, [renderer, input, output], { cwd: directory, encoding: 'utf8' });
  return { ...result, output };
}

// An authored viewBox that cannot hold an entity used to pass silently: the
// table was clipped or absent and the receipt still read green. The validator
// names the entity and offers the pixel-exact wider canvas.
test('an entity that falls outside the canvas fails with an out-of-bounds diagnostic', () => {
  const diagram = {
    schema_version: 1,
    diagram_type: 'erd',
    meta: { title: 'Orders', output: 'orders.html', viewBox: [400, 300] },
    layout: { mode: 'grid' },
    entities: [
      { id: 'customer', label: 'customer', row: 0, col: 0, attributes: [{ name: 'id', type: 'bigint', key: 'pk' }] },
      { id: 'order', label: 'order', row: 0, col: 1, attributes: [
        { name: 'id', type: 'bigint', key: 'pk' },
        { name: 'customer_id', type: 'bigint', key: 'fk', references: 'customer.id' },
      ] },
    ],
    relationships: [{ id: 'customer_order', from: 'order', to: 'customer', fromCardinality: 'many', toCardinality: 'one' }],
  };
  const { status, stdout, stderr } = render(diagram);
  assert.notEqual(status, 0, 'an entity outside the authored viewBox is not a pass');
  const message = stdout + stderr;
  assert.match(message, /layout\/component-out-of-bounds/);
  assert.match(message, /"order" falls outside the viewBox 400x300/);
  assert.match(message, /set meta\.viewBox to at least \[568, 300\]/);
});

// A hand-placed entity behind the origin is rescued by an exact move: the
// repair names the overflow per side, not a rounded guess.
test('a negative pos reports the exact move back onto the canvas', () => {
  const diagram = {
    schema_version: 1,
    diagram_type: 'erd',
    meta: { title: 'Offset', output: 'offset.html', viewBox: [640, 300] },
    entities: [
      { id: 'stray', label: 'stray', pos: [-40, -20], attributes: [{ name: 'id', type: 'bigint', key: 'pk' }] },
      { id: 'home', label: 'home', pos: [120, 40], attributes: [{ name: 'id', type: 'bigint', key: 'pk' }] },
    ],
    relationships: [{ id: 'link', from: 'stray', to: 'home', fromCardinality: 'many', toCardinality: 'one' }],
  };
  const { status, stderr } = render(diagram);
  assert.notEqual(status, 0, 'an entity past the top-left corner is not a pass');
  assert.match(stderr, /move entity "stray" right by 40px/);
  assert.match(stderr, /move entity "stray" down by 20px/);
  assert.doesNotMatch(stderr, /shrink/, 'an automatic canvas grows around a moved entity');
});

// Applying the offered canvas must leave the diagram valid: the reserved legend
// band sits below the lowest box, so the recommended height includes it.
test('the taller-canvas fix reserves the legend band below the entity', () => {
  const diagram = {
    schema_version: 1,
    diagram_type: 'erd',
    // 240 is the schema minimum height; the entity is placed to run past it.
    meta: { title: 'Low', output: 'low.html', viewBox: [640, 240] },
    entities: [
      { id: 'low', label: 'low', pos: [40, 200], attributes: [{ name: 'id', type: 'bigint', key: 'pk' }] },
      { id: 'peer', label: 'peer', pos: [320, 40], attributes: [{ name: 'id', type: 'bigint', key: 'pk' }] },
    ],
    relationships: [{ id: 'link', from: 'low', to: 'peer', fromCardinality: 'many', toCardinality: 'one' }],
  };
  const rejected = render(diagram);
  assert.notEqual(rejected.status, 0);
  const fix = rejected.stderr.match(/set meta\.viewBox to at least \[640, (\d+)\]/);
  assert.ok(fix, rejected.stderr);
  const height = Number(fix[1]);
  assert.ok(height > 240 + 34, 'the fix is taller than the box plus one legend band');
  diagram.meta.viewBox = [640, height];
  const repaired = render(diagram);
  assert.equal(repaired.status, 0, repaired.stderr);
});

// Decimal coordinates add in binary floating point: a box that ends exactly on
// the canvas edge can leave a residual (80.4 + 240.3 - 320.7 is 5.7e-14) and
// must still validate.
test('a box that ends flush on a decimal canvas edge validates', () => {
  const diagram = {
    schema_version: 1,
    diagram_type: 'erd',
    // The legend is hidden so that a box flush with the bottom edge tests the
    // float tolerance alone, without also needing the legend band.
    meta: { title: 'Decimal', output: 'decimal.html', viewBox: [320.7, 240.2], legend: { mode: 'hidden' } },
    // A one-attribute entity measures 56 tall, so 184.2 + 56 is the bottom edge.
    entities: [
      { id: 'edge', label: 'edge', pos: [80.4, 184.2], width: 240.3, attributes: [{ name: 'id', type: 'bigint', key: 'pk' }] },
    ],
    relationships: [],
  };
  const { status, stderr } = render(diagram);
  assert.equal(status, 0, stderr);
});

// A width is authored, so shrinking it is an executable repair — but a box that
// fits inside a wider canvas is told to grow the canvas first and shrink only
// as the fallback, so the authored width and its text can be preserved.
test('an over-wide entity grows the canvas first and shrinks only as the fallback', () => {
  const entities = (pos, width) => ([
    { id: 'wide', label: 'wide', pos, width, attributes: [{ name: 'id', type: 'bigint', key: 'pk' }] },
    { id: 'peer', label: 'peer', pos: [40, 180], attributes: [{ name: 'id', type: 'bigint', key: 'pk' }] },
  ]);
  const base = { schema_version: 1, diagram_type: 'erd', meta: { title: 'W', output: 'w.html', viewBox: [640, 300] } };
  const tooWide = render({ ...base, entities: entities([-40, 40], 700) });
  assert.match(tooWide.stderr, /right by 40px and set meta\.viewBox to at least \[700, 300\]/);
  assert.match(tooWide.stderr, /or .*shrink its width by at least 60px/);

  const fitsWider = render({ ...base, entities: entities([32, 40], 700) });
  assert.match(fitsWider.stderr, /set meta\.viewBox to at least \[732, 300\]/);
  assert.doesNotMatch(fitsWider.stderr, /shrink/);
});

// A narrow canvas wraps the legend into several rows. The suggested height is
// measured at the suggested width, so applying it leaves a renderable diagram
// instead of moving the failure to legend/vertical-overflow.
test('the taller-canvas fix reserves every wrapped legend row', () => {
  const diagram = {
    schema_version: 1, diagram_type: 'erd',
    meta: { title: 'Narrow', output: 'narrow.html', viewBox: [320, 240] },
    entities: [
      { id: 'low', label: 'low', pos: [40, 240], attributes: [{ name: 'id', type: 'bigint', key: 'pk' }] },
      { id: 'peer', label: 'peer', pos: [40, 40], attributes: [
        { name: 'parent_id', type: 'bigint', key: 'fk', references: 'low.id' },
        { name: 'code', type: 'varchar(32)', key: 'uk' },
      ] },
    ],
    relationships: [
      { id: 'a', from: 'peer', to: 'low', fromCardinality: 'many', toCardinality: 'one' },
      { id: 'b', from: 'peer', to: 'low', fromCardinality: 'many', toCardinality: 'one', label: 'alt' },
    ],
  };
  const rejected = render(diagram);
  assert.notEqual(rejected.status, 0, 'the overflowing table is not a pass');
  const [, height] = rejected.stderr.match(/set meta\.viewBox to at least \[320, (\d+)\]/);
  assert.ok(Number(height) > 296 + 24 + 34, 'the fix reserves more than one legend row');
  diagram.meta.viewBox = [320, Number(height)];
  const repaired = render(diagram);
  assert.equal(repaired.status, 0, repaired.stderr);
});

// A table crossing both horizontal edges keeps its authored width first: the
// repair moves it to the origin and grows the canvas, because shrinking it
// would fail the attribute text that needs the width.
test('a table crossing both horizontal edges is moved and the canvas grown, not shrunk', () => {
  const diagram = {
    schema_version: 1, diagram_type: 'erd',
    meta: { title: 'Cross', output: 'cross.html', viewBox: [320, 240] },
    entities: [
      { id: 'wide', label: 'wide', pos: [-20, 40], width: 520, attributes: [
        { name: 'customer_reference_code', type: 'varchar(64)', key: 'pk' },
        { name: 'external_billing_account_number', type: 'varchar(64)' },
      ] },
      { id: 'peer', label: 'peer', pos: [40, 160], attributes: [{ name: 'id', type: 'bigint', key: 'pk' }] },
    ],
    relationships: [{ id: 'a', from: 'wide', to: 'peer', fromCardinality: 'many', toCardinality: 'one' }],
  };
  const rejected = render(diagram);
  assert.notEqual(rejected.status, 0);
  const first = rejected.stderr.match(/Fix: (move entity "wide" right by 20px and set meta\.viewBox to at least \[\d+, \d+\])/)[1];
  assert.match(first, /set meta\.viewBox to at least \[520, \d+\]/, 'the first repair keeps the 520px width');
  assert.match(rejected.stderr, /; or .*shrink its width/, 'shrinking is offered only as the fallback');
  const [, width, height] = first.match(/\[(\d+), (\d+)\]/);
  diagram.entities[0].pos = [0, 40];
  diagram.meta.viewBox = [Number(width), Number(height)];
  const repaired = render(diagram);
  assert.equal(repaired.status, 0, repaired.stderr);
});

// The legend is measured at the rendered font size, not the footprint default.
// At 8px these two labels share a row; at the rendered 10px they need two, so
// the suggested height must include that extra row.
test('the taller-canvas fix measures the legend at the rendered font size', () => {
  const diagram = {
    schema_version: 1, diagram_type: 'erd',
    meta: { title: 'F', output: 'f.html', viewBox: [400, 240] },
    entities: [
      { id: 'low', label: 'low', pos: [40, 240], attributes: [{ name: 'id', type: 'bigint', key: 'pk' }] },
      { id: 'peer', label: 'peer', pos: [40, 40], attributes: [
        { name: 'id', type: 'bigint', key: 'pk' },
        { name: 'code', type: 'varchar(32)', key: 'uk' },
      ] },
    ],
    relationships: [{ id: 'a', from: 'peer', to: 'low', fromCardinality: 'many', toCardinality: 'one' }],
  };
  const rejected = render(diagram);
  assert.notEqual(rejected.status, 0);
  const [, height] = rejected.stderr.match(/set meta\.viewBox to at least \[400, (\d+)\]/);
  diagram.meta.viewBox = [400, Number(height)];
  const repaired = render(diagram);
  assert.equal(repaired.status, 0, repaired.stderr);
});

// A legend label wider than the canvas minus margins must widen the canvas,
// not just its height, or applying the repair fails with label-too-wide.
test('a too-wide legend label widens the suggested canvas', () => {
  const diagram = {
    schema_version: 1, diagram_type: 'erd',
    meta: {
      title: 'W', output: 'w.html', viewBox: [320, 240],
      legend: { entries: { pk: { label: 'Primary key for records linked to the account' } } },
    },
    entities: [
      { id: 'wide', label: 'wide', pos: [-20, 40], width: 350, attributes: [{ name: 'id', type: 'bigint', key: 'pk' }] },
      { id: 'peer', label: 'peer', pos: [40, 160], attributes: [{ name: 'id', type: 'bigint', key: 'pk' }] },
    ],
    relationships: [{ id: 'a', from: 'peer', to: 'wide', fromCardinality: 'many', toCardinality: 'one' }],
  };
  const rejected = render(diagram);
  assert.notEqual(rejected.status, 0);
  const [, width] = rejected.stderr.match(/set meta\.viewBox to at least \[(\d+), \d+\]/);
  assert.ok(Number(width) > 400, `the label widened the canvas to ${width}`);
  diagram.entities[0].pos = [0, 40];
  const [, height] = rejected.stderr.match(/set meta\.viewBox to at least \[\d+, (\d+)\]/);
  diagram.meta.viewBox = [Number(width), Number(height)];
  const repaired = render(diagram);
  assert.equal(repaired.status, 0, repaired.stderr);
});

// An unplaced table cannot produce a finite bottom edge. Its placement error
// is reported separately; the bounds repair for the placed table must stay
// numeric.
test('an unplaced sibling never puts NaN into the suggested canvas', () => {
  const diagram = {
    schema_version: 1, diagram_type: 'erd',
    meta: { title: 'N', output: 'n.html', viewBox: [320, 240] },
    entities: [
      { id: 'placed', label: 'placed', pos: [40, 240], attributes: [{ name: 'id', type: 'bigint', key: 'pk' }] },
      { id: 'unplaced', label: 'unplaced', attributes: [{ name: 'id', type: 'bigint', key: 'pk' }] },
    ],
    relationships: [],
  };
  const { stderr } = render(diagram);
  assert.match(stderr, /layout\/component-out-of-bounds/);
  assert.doesNotMatch(stderr, /NaN/);
});
