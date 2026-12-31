/**
 * Pure 3D geometry, snapping, projection, and unit formatting utilities
 * for WebXR AR measurements. Zero external dependencies for easy unit testing.
 */

export const SUPPORTED_UNITS = ['cm', 'm', 'mm', 'in'];

/**
 * Euclidean distance in meters between two 3D points.
 * @param {{x:number,y:number,z:number}} a
 * @param {{x:number,y:number,z:number}} b
 * @returns {number}
 */
export function distance3D(a, b) {
  return Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
}

/**
 * Midpoint between two 3D points.
 */
export function midpoint3D(a, b) {
  return {
    x: (a.x + b.x) * 0.5,
    y: (a.y + b.y) * 0.5,
    z: (a.z + b.z) * 0.5,
  };
}

/**
 * Computes the closest point on the vertical axis passing through `basePoint`
 * (aligned with world +Y gravity) to the camera center ray (rayOrigin + t * rayDirection).
 * Allows accurate vertical height measurement even against featureless white walls.
 *
 * @param {{x:number,y:number,z:number}} basePoint
 * @param {{x:number,y:number,z:number}} rayOrigin
 * @param {{x:number,y:number,z:number}} rayDirection - Does not need to be pre-normalized.
 * @returns {{x:number,y:number,z:number,height:number} | null}
 */
export function projectVerticalTarget(basePoint, rayOrigin, rayDirection) {
  const len = Math.hypot(rayDirection.x, rayDirection.y, rayDirection.z);
  if (len < 1e-6) return null;

  const dx = rayDirection.x / len;
  const dy = rayDirection.y / len;
  const dz = rayDirection.z / len;

  const denom = 1 - dy * dy;
  if (denom < 1e-4) {
    // Camera is pointing nearly straight up or down (parallel to vertical line)
    return null;
  }

  const wx = basePoint.x - rayOrigin.x;
  const wy = basePoint.y - rayOrigin.y;
  const wz = basePoint.z - rayOrigin.z;

  const d = wy; // u · w0, where u = (0, 1, 0)
  const e = dx * wx + dy * wy + dz * wz; // v · w0

  const t = (e - dy * d) / denom;
  if (t <= 0.05) {
    // Intersection is behind the camera
    return null;
  }

  const h = (dy * e - d) / denom;
  // Guard against extreme grazing angles producing absurd heights
  if (!Number.isFinite(h) || Math.abs(h) > 15) {
    return null;
  }

  return {
    x: basePoint.x,
    y: basePoint.y + h,
    z: basePoint.z,
    height: h,
  };
}

/**
 * Intersects the camera center ray with the horizontal plane passing through
 * `basePoint.y`. Allows measuring across glossy floors, doorway gaps, or low-texture
 * areas once a starting point is placed on the floor or table.
 *
 * @param {{x:number,y:number,z:number}} basePoint
 * @param {{x:number,y:number,z:number}} rayOrigin
 * @param {{x:number,y:number,z:number}} rayDirection
 * @returns {{x:number,y:number,z:number} | null}
 */
export function projectHorizontalTarget(basePoint, rayOrigin, rayDirection) {
  const len = Math.hypot(rayDirection.x, rayDirection.y, rayDirection.z);
  if (len < 1e-6) return null;

  const dx = rayDirection.x / len;
  const dy = rayDirection.y / len;
  const dz = rayDirection.z / len;

  if (Math.abs(dy) < 0.04) {
    // Ray is nearly parallel to the horizontal plane
    return null;
  }

  const t = (basePoint.y - rayOrigin.y) / dy;
  if (!Number.isFinite(t) || t <= 0.1 || t > 12) {
    return null;
  }

  return {
    x: rayOrigin.x + dx * t,
    y: basePoint.y,
    z: rayOrigin.z + dz * t,
  };
}

/**
 * Intersects the camera center ray with an arbitrary 3D plane defined by
 * `planePoint` and `planeNormal`. Used for Wall Plane mode and off-surface
 * continuation when ARCore hit-test loses texture on blank painted walls.
 *
 * @param {{x:number,y:number,z:number}} planePoint
 * @param {{x:number,y:number,z:number}} planeNormal
 * @param {{x:number,y:number,z:number}} rayOrigin
 * @param {{x:number,y:number,z:number}} rayDirection
 * @param {number} maxDistance
 * @returns {{x:number,y:number,z:number} | null}
 */
export function projectPlaneTarget(
  planePoint,
  planeNormal,
  rayOrigin,
  rayDirection,
  maxDistance = 12
) {
  const rLen = Math.hypot(rayDirection.x, rayDirection.y, rayDirection.z);
  const nLen = Math.hypot(planeNormal.x, planeNormal.y, planeNormal.z);
  if (rLen < 1e-6 || nLen < 1e-6) return null;

  const dx = rayDirection.x / rLen;
  const dy = rayDirection.y / rLen;
  const dz = rayDirection.z / rLen;

  const nx = planeNormal.x / nLen;
  const ny = planeNormal.y / nLen;
  const nz = planeNormal.z / nLen;

  const denom = dx * nx + dy * ny + dz * nz;
  if (Math.abs(denom) < 0.05) {
    // Ray is nearly parallel to the plane
    return null;
  }

  const wx = planePoint.x - rayOrigin.x;
  const wy = planePoint.y - rayOrigin.y;
  const wz = planePoint.z - rayOrigin.z;
  const t = (wx * nx + wy * ny + wz * nz) / denom;

  if (!Number.isFinite(t) || t <= 0.1 || t > maxDistance) {
    return null;
  }

  return {
    x: rayOrigin.x + dx * t,
    y: rayOrigin.y + dy * t,
    z: rayOrigin.z + dz * t,
  };
}

/**
 * Computes a unit vertical wall normal (y = 0) oriented toward the camera.
 * Priority:
 *  1) Real vertical surface normal reported by ARCore hit-test (|ny| < 0.45)
 *  2) Horizontal edge between two base points along the wall (>= 0.15 m apart)
 *  3) Opposite of the camera's horizontal viewing direction when the point was placed
 *
 * @param {{position:{x:number,y:number,z:number}, normal?:{x:number,y:number,z:number}|null, camForwardXZ?:{x:number,z:number}|null}} anchorPoint
 * @param {{position:{x:number,y:number,z:number}} | null} secondPoint
 * @param {{x:number,y:number,z:number} | null} camPos
 * @returns {{x:number,y:number,z:number}}
 */
export function computeWallNormal(anchorPoint, secondPoint = null, camPos = null) {
  let nx = 0;
  let nz = 1;

  if (anchorPoint?.normal && Math.abs(anchorPoint.normal.y) < 0.45) {
    const hLen = Math.hypot(anchorPoint.normal.x, anchorPoint.normal.z);
    if (hLen > 1e-4) {
      nx = anchorPoint.normal.x / hLen;
      nz = anchorPoint.normal.z / hLen;
    }
  } else if (secondPoint?.position && anchorPoint?.position) {
    const ex = secondPoint.position.x - anchorPoint.position.x;
    const ez = secondPoint.position.z - anchorPoint.position.z;
    const eLen = Math.hypot(ex, ez);
    if (eLen >= 0.15) {
      nx = -ez / eLen;
      nz = ex / eLen;
    } else if (anchorPoint.camForwardXZ) {
      const fLen = Math.hypot(anchorPoint.camForwardXZ.x, anchorPoint.camForwardXZ.z);
      if (fLen > 1e-4) {
        nx = -anchorPoint.camForwardXZ.x / fLen;
        nz = -anchorPoint.camForwardXZ.z / fLen;
      }
    }
  } else if (anchorPoint?.camForwardXZ) {
    const fLen = Math.hypot(anchorPoint.camForwardXZ.x, anchorPoint.camForwardXZ.z);
    if (fLen > 1e-4) {
      nx = -anchorPoint.camForwardXZ.x / fLen;
      nz = -anchorPoint.camForwardXZ.z / fLen;
    }
  }

  // Ensure normal faces toward camera so the reticle lies cleanly facing the user
  if (camPos && anchorPoint?.position) {
    const toCamX = camPos.x - anchorPoint.position.x;
    const toCamZ = camPos.z - anchorPoint.position.z;
    if (toCamX * nx + toCamZ * nz < 0) {
      nx = -nx;
      nz = -nz;
    }
  }

  return { x: nx, y: 0, z: nz };
}

/**
 * Calculates total polyline length and per-segment lengths in meters.
 * @param {Array<{x:number,y:number,z:number}>} points
 * @param {boolean} isClosed
 */
export function computePathMetrics(points, isClosed = false) {
  const segments = [];
  let total = 0;

  for (let i = 0; i < points.length - 1; i++) {
    const dist = distance3D(points[i], points[i + 1]);
    segments.push({
      fromIndex: i,
      toIndex: i + 1,
      distance: dist,
      midpoint: midpoint3D(points[i], points[i + 1]),
    });
    total += dist;
  }

  if (isClosed && points.length >= 3) {
    const last = points.length - 1;
    const dist = distance3D(points[last], points[0]);
    segments.push({
      fromIndex: last,
      toIndex: 0,
      distance: dist,
      midpoint: midpoint3D(points[last], points[0]),
    });
    total += dist;
  }

  return { segments, total };
}

/**
 * Computes the area (in m²), best-fit normal, and centroid of a 3D polygon
 * using Newell's method + planar 2D Shoelace projection. Works for horizontal
 * floors, vertical walls, and tilted surfaces.
 *
 * @param {Array<{x:number,y:number,z:number}>} points
 * @returns {{ area: number, centroid: {x:number,y:number,z:number}, normal: {x:number,y:number,z:number} } | null}
 */
export function computePolygonArea3D(points) {
  const n = points.length;
  if (n < 3) return null;

  // Centroid
  let cx = 0;
  let cy = 0;
  let cz = 0;
  for (const p of points) {
    cx += p.x;
    cy += p.y;
    cz += p.z;
  }
  const centroid = { x: cx / n, y: cy / n, z: cz / n };

  // Newell normal vector
  let nx = 0;
  let ny = 0;
  let nz = 0;
  for (let i = 0; i < n; i++) {
    const cur = points[i];
    const next = points[(i + 1) % n];
    nx += (cur.y - next.y) * (cur.z + next.z);
    ny += (cur.z - next.z) * (cur.x + next.x);
    nz += (cur.x - next.x) * (cur.y + next.y);
  }

  const normalLen = Math.hypot(nx, ny, nz);
  if (normalLen < 1e-8) {
    return { area: 0, centroid, normal: { x: 0, y: 1, z: 0 } };
  }

  const normal = { x: nx / normalLen, y: ny / normalLen, z: nz / normalLen };

  // Build orthonormal basis (u, v) on the polygon plane
  const ref = Math.abs(normal.y) < 0.9 ? { x: 0, y: 1, z: 0 } : { x: 1, y: 0, z: 0 };
  // u = normalize(cross(ref, normal))
  let ux = ref.y * normal.z - ref.z * normal.y;
  let uy = ref.z * normal.x - ref.x * normal.z;
  let uz = ref.x * normal.y - ref.y * normal.x;
  const uLen = Math.hypot(ux, uy, uz);
  ux /= uLen;
  uy /= uLen;
  uz /= uLen;

  // v = cross(normal, u)
  const vx = normal.y * uz - normal.z * uy;
  const vy = normal.z * ux - normal.x * uz;
  const vz = normal.x * uy - normal.y * ux;

  // 2D Shoelace formula in (u, v) coordinates
  let doubleArea = 0;
  for (let i = 0; i < n; i++) {
    const p1 = points[i];
    const p2 = points[(i + 1) % n];

    const u1 = (p1.x - centroid.x) * ux + (p1.y - centroid.y) * uy + (p1.z - centroid.z) * uz;
    const v1 = (p1.x - centroid.x) * vx + (p1.y - centroid.y) * vy + (p1.z - centroid.z) * vz;
    const u2 = (p2.x - centroid.x) * ux + (p2.y - centroid.y) * uy + (p2.z - centroid.z) * uz;
    const v2 = (p2.x - centroid.x) * vx + (p2.y - centroid.y) * vy + (p2.z - centroid.z) * vz;

    doubleArea += u1 * v2 - u2 * v1;
  }

  return {
    area: Math.abs(doubleArea) * 0.5,
    centroid,
    normal,
  };
}

/**
 * Checks whether a candidate 3D point should magnetically snap to the first
 * vertex (to close a polygon) or to another existing vertex.
 *
 * @param {{x:number,y:number,z:number}} candidate
 * @param {Array<{x:number,y:number,z:number}>} points
 * @param {number} closeThresholdMeters
 * @returns {{ snapped: boolean, type: 'close-polygon'|'none', index: number, point: {x:number,y:number,z:number} }}
 */
export function findSnapTarget(candidate, points, closeThresholdMeters = 0.06) {
  if (points.length >= 3) {
    const distToStart = distance3D(candidate, points[0]);
    if (distToStart <= closeThresholdMeters) {
      return {
        snapped: true,
        type: 'close-polygon',
        index: 0,
        point: { ...points[0] },
      };
    }
  }
  return {
    snapped: false,
    type: 'none',
    index: -1,
    point: candidate,
  };
}

/**
 * Projects a 3D world point to 2D viewport pixel coordinates using a
 * column-major 4x4 View-Projection matrix (same layout as Three.js Matrix4.elements).
 * Returns `visible: false` when behind the camera or outside generous clip bounds.
 */
export function projectWorldToScreen(point, viewProjElements, viewportWidth, viewportHeight) {
  const m = viewProjElements;
  const x = point.x;
  const y = point.y;
  const z = point.z;

  const clipX = m[0] * x + m[4] * y + m[8] * z + m[12];
  const clipY = m[1] * x + m[5] * y + m[9] * z + m[13];
  const clipZ = m[2] * x + m[6] * y + m[10] * z + m[14];
  const clipW = m[3] * x + m[7] * y + m[11] * z + m[15];

  // Behind camera near plane
  if (clipW <= 0.02) {
    return { x: 0, y: 0, visible: false };
  }

  const ndcX = clipX / clipW;
  const ndcY = clipY / clipW;
  const ndcZ = clipZ / clipW;

  const inDepth = ndcZ >= -1 && ndcZ <= 1;
  const inBounds = ndcX >= -1.25 && ndcX <= 1.25 && ndcY >= -1.25 && ndcY <= 1.25;

  return {
    x: (ndcX * 0.5 + 0.5) * viewportWidth,
    y: (-ndcY * 0.5 + 0.5) * viewportHeight,
    visible: inDepth && inBounds,
  };
}

/**
 * Formats a length in meters according to the chosen display unit and
 * optional calibration scale multiplier.
 */
export function formatLength(meters, unit = 'cm', scaleFactor = 1.0) {
  const scaled = Math.max(0, meters * scaleFactor);
  switch (unit) {
    case 'mm':
      return `${Math.round(scaled * 1000)} mm`;
    case 'm':
      return `${scaled.toFixed(2).replace('.', ',')} m`;
    case 'in': {
      const totalInches = scaled / 0.0254;
      if (totalInches >= 36) {
        const feet = Math.floor(totalInches / 12);
        const remInches = (totalInches - feet * 12).toFixed(1);
        return `${feet}' ${remInches}"`;
      }
      return `${totalInches.toFixed(1)} pol`;
    }
    case 'cm':
    default: {
      const cm = scaled * 100;
      return `${cm.toFixed(1).replace('.', ',')} cm`;
    }
  }
}

/**
 * Formats an area in square meters according to the display unit and
 * optional calibration scale multiplier (squared for area).
 */
export function formatArea(sqMeters, unit = 'cm', scaleFactor = 1.0) {
  const scaled = Math.max(0, sqMeters * scaleFactor * scaleFactor);
  if (unit === 'in') {
    const sqFeet = scaled * 10.7639104;
    return `${sqFeet.toFixed(2)} ft²`;
  }
  if (scaled < 0.1 && (unit === 'cm' || unit === 'mm')) {
    const sqCm = scaled * 10000;
    return `${sqCm.toFixed(0)} cm²`;
  }
  return `${scaled.toFixed(2).replace('.', ',')} m²`;
}
