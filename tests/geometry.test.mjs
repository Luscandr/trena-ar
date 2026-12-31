import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computePathMetrics,
  computePolygonArea3D,
  computeWallNormal,
  distance3D,
  findSnapTarget,
  formatArea,
  formatLength,
  projectHorizontalTarget,
  projectPlaneTarget,
  projectVerticalTarget,
  projectWorldToScreen,
} from '../src/geometry.js';

test('distance3D calculates accurate 3D Euclidean length', () => {
  assert.equal(distance3D({ x: 0, y: 0, z: 0 }, { x: 3, y: 4, z: 0 }), 5);
  assert.ok(Math.abs(distance3D({ x: 1, y: 2, z: 3 }, { x: 1, y: 2, z: 4.25 }) - 1.25) < 1e-9);
});

test('projectVerticalTarget computes exact height on vertical axis without wall hit', () => {
  // Camera at (0, 1, 2) looking up 45 deg toward -Z, base at (0, 0, 0) -> height at z=0 should be 3.0m
  const result = projectVerticalTarget(
    { x: 0, y: 0, z: 0 },
    { x: 0, y: 1, z: 2 },
    { x: 0, y: Math.SQRT1_2, z: -Math.SQRT1_2 }
  );
  assert.ok(result);
  assert.ok(Math.abs(result.height - 3.0) < 1e-6);
  assert.equal(result.x, 0);
  assert.equal(result.z, 0);
  assert.ok(Math.abs(result.y - 3.0) < 1e-6);
});

test('projectHorizontalTarget intersects horizontal floor plane accurately', () => {
  // Camera at (0, 1.5, 0) looking down 45 deg toward -Z -> hits y=0 at (0, 0, -1.5)
  const hit = projectHorizontalTarget(
    { x: 0.5, y: 0, z: -1 },
    { x: 0, y: 1.5, z: 0 },
    { x: 0, y: -Math.SQRT1_2, z: -Math.SQRT1_2 }
  );
  assert.ok(hit);
  assert.ok(Math.abs(hit.x - 0) < 1e-6);
  assert.equal(hit.y, 0);
  assert.ok(Math.abs(hit.z - -1.5) < 1e-6);

  // Looking up away from floor returns null
  const miss = projectHorizontalTarget(
    { x: 0, y: 0, z: 0 },
    { x: 0, y: 1.5, z: 0 },
    { x: 0, y: 0.5, z: -1 }
  );
  assert.equal(miss, null);
});

test('projectPlaneTarget and computeWallNormal measure width & height across blank vertical walls', () => {
  // Wall at z = -2 facing +Z; camera at (0, 1.5, 0) looking toward (+1, +0.5, -2)
  const base = { position: { x: 0, y: 0, z: -2 }, normal: { x: 0, y: 1, z: 0 }, camForwardXZ: { x: 0, z: -1 } };
  const wallNormal = computeWallNormal(base, null, { x: 0, y: 1.5, z: 0 });
  assert.ok(Math.abs(wallNormal.x) < 1e-6);
  assert.equal(wallNormal.y, 0);
  assert.ok(Math.abs(wallNormal.z - 1) < 1e-6);

  const hit = projectPlaneTarget(
    base.position,
    wallNormal,
    { x: 0, y: 1.5, z: 0 },
    { x: 1, y: 0.5, z: -2 }
  );
  assert.ok(hit);
  assert.ok(Math.abs(hit.x - 1.0) < 1e-6);
  assert.ok(Math.abs(hit.y - 2.0) < 1e-6);
  assert.ok(Math.abs(hit.z - -2.0) < 1e-6);

  // Two points along an angled baseboard accurately derive wall normal
  const p0 = { position: { x: 0, y: 0, z: -2 }, normal: { x: 0, y: 1, z: 0 } };
  const p1 = { position: { x: 1, y: 0, z: -1 }, normal: { x: 0, y: 1, z: 0 } };
  const angledNormal = computeWallNormal(p0, p1, { x: -1, y: 1.5, z: 0 });
  assert.ok(Math.abs(angledNormal.y) < 1e-6);
  assert.ok(Math.abs(angledNormal.x * 1 + angledNormal.z * 1) < 1e-6);
  assert.ok(angledNormal.x < 0); // faces toward camera at x = -1
});

test('projectVerticalTarget returns null when looking behind or straight up', () => {
  // Looking away from base point
  const behind = projectVerticalTarget(
    { x: 0, y: 0, z: 0 },
    { x: 0, y: 1, z: 2 },
    { x: 0, y: 0, z: 1 }
  );
  assert.equal(behind, null);

  // Looking straight up parallel to vertical axis
  const parallel = projectVerticalTarget(
    { x: 0, y: 0, z: 0 },
    { x: 0, y: 1, z: 2 },
    { x: 0, y: 1, z: 0 }
  );
  assert.equal(parallel, null);
});

test('computePolygonArea3D handles horizontal floor and vertical wall rectangles', () => {
  // 2m x 1.5m horizontal table = 3.0 m²
  const floorRect = [
    { x: 0, y: 0.75, z: 0 },
    { x: 2, y: 0.75, z: 0 },
    { x: 2, y: 0.75, z: -1.5 },
    { x: 0, y: 0.75, z: -1.5 },
  ];
  const floorPoly = computePolygonArea3D(floorRect);
  assert.ok(floorPoly);
  assert.ok(Math.abs(floorPoly.area - 3.0) < 1e-6);
  assert.ok(Math.abs(floorPoly.centroid.x - 1.0) < 1e-6);

  // 0.82m x 2.10m vertical doorway = 1.722 m²
  const wallRect = [
    { x: 0, y: 0, z: -2 },
    { x: 0.82, y: 0, z: -2 },
    { x: 0.82, y: 2.1, z: -2 },
    { x: 0, y: 2.1, z: -2 },
  ];
  const wallPoly = computePolygonArea3D(wallRect);
  assert.ok(wallPoly);
  assert.ok(Math.abs(wallPoly.area - 1.722) < 1e-6);
});

test('computePathMetrics sums polyline and closed polygon perimeter accurately', () => {
  const pts = [
    { x: 0, y: 0, z: 0 },
    { x: 1, y: 0, z: 0 },
    { x: 1, y: 0, z: -2 },
    { x: 0, y: 0, z: -2 },
  ];
  const open = computePathMetrics(pts, false);
  assert.equal(open.segments.length, 3);
  assert.ok(Math.abs(open.total - 4.0) < 1e-6);

  const closed = computePathMetrics(pts, true);
  assert.equal(closed.segments.length, 4);
  assert.ok(Math.abs(closed.total - 6.0) < 1e-6);
});

test('findSnapTarget snaps magnetically to first point when closing >= 3 vertices', () => {
  const pts = [
    { x: 0, y: 0, z: 0 },
    { x: 1, y: 0, z: 0 },
    { x: 1, y: 0, z: -1 },
  ];
  const nearStart = findSnapTarget({ x: 0.03, y: 0, z: -0.02 }, pts, 0.06);
  assert.equal(nearStart.snapped, true);
  assert.equal(nearStart.type, 'close-polygon');
  assert.deepEqual(nearStart.point, pts[0]);

  const far = findSnapTarget({ x: 0.3, y: 0, z: -0.3 }, pts, 0.06);
  assert.equal(far.snapped, false);
});

test('projectWorldToScreen hides points behind camera near plane', () => {
  // Identity projection looking down -Z with perspective-like W = -z
  // Column-major 4x4: clipX = x, clipY = y, clipZ = -z, clipW = -z
  const mat = [
    1, 0, 0, 0,
    0, 1, 0, 0,
    0, 0, -1, -1,
    0, 0, 0, 0,
  ];
  const front = projectWorldToScreen({ x: 0, y: 0, z: -2 }, mat, 1000, 2000);
  assert.equal(front.visible, true);
  assert.equal(front.x, 500);
  assert.equal(front.y, 1000);

  const behind = projectWorldToScreen({ x: 0, y: 0, z: 1 }, mat, 1000, 2000);
  assert.equal(behind.visible, false);
});

test('formatLength and formatArea respect units and calibration scaleFactor', () => {
  assert.equal(formatLength(1.234, 'cm', 1.0), '123,4 cm');
  assert.equal(formatLength(1.234, 'm', 1.0), '1,23 m');
  assert.equal(formatLength(0.25, 'mm', 1.0), '250 mm');
  assert.equal(formatLength(1.0, 'cm', 1.02), '102,0 cm');

  assert.equal(formatArea(2.5, 'cm', 1.0), '2,50 m²');
  assert.equal(formatArea(0.05, 'cm', 1.0), '500 cm²');
  assert.equal(formatArea(1.0, 'm', 1.02), '1,04 m²');
});
