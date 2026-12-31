/**
 * Three.js + WebXR Immersive AR engine for the Galaxy S25+ (Chrome / Samsung Internet),
 * plus a built-in 3D Simulator mode for testing/previewing on desktop without WebXR.
 */

import * as THREE from '../vendor/three.module.min.js';
import {
  computePathMetrics,
  computePolygonArea3D,
  computeWallNormal,
  distance3D,
  findSnapTarget,
  midpoint3D,
  projectHorizontalTarget,
  projectPlaneTarget,
  projectVerticalTarget,
  projectWorldToScreen,
} from './geometry.js';

const COLOR_AMBER = 0xf5b82e;
const COLOR_EMERALD = 0x2ecc71;
const COLOR_SKY = 0x38bdf8;
const COLOR_VIOLET = 0xc084fc;
const COLOR_WHITE = 0xffffff;
const COLOR_DARK = 0x111318;

const UP_VEC = new THREE.Vector3(0, 1, 0);
const _tmpVecA = new THREE.Vector3();
const _tmpVecB = new THREE.Vector3();
const _tmpVecDiff = new THREE.Vector3();
const _tmpQuat = new THREE.Quaternion();

/**
 * Forces Three.js 0.170.0 WebXRManager to use the classic XRWebGLLayer (baseLayer)
 * path instead of XRProjectionLayer, avoiding Android Chrome 147+ projection layer
 * rendering bugs on Samsung Galaxy Adreno GPUs (crbug.com/579302690).
 */
function forceClassicXRWebGLLayer(session) {
  const restores = [];

  try {
    if (typeof XRRenderState !== 'undefined' && 'layers' in XRRenderState.prototype) {
      const desc = Object.getOwnPropertyDescriptor(XRRenderState.prototype, 'layers');
      Object.defineProperty(XRRenderState.prototype, 'layers', {
        get: () => undefined,
        configurable: true,
      });
      if (desc) {
        restores.push(() => {
          try {
            Object.defineProperty(XRRenderState.prototype, 'layers', desc);
          } catch {
            // Ignore
          }
        });
      }
    }
  } catch {
    // Ignore if prototype property cannot be redefined
  }

  try {
    if (session?.renderState && session.renderState.layers !== undefined) {
      Object.defineProperty(session.renderState, 'layers', {
        get: () => undefined,
        configurable: true,
      });
    }
  } catch {
    // Ignore if instance property cannot be redefined
  }

  return () => {
    for (const restore of restores) restore();
  };
}

/**
 * Creates a crisp 3D cylinder mesh connecting point A to point B.
 * Android WebGL ignores linewidth > 1 on gl.LINES, so thin cylinders ensure
 * razor-sharp, legible tape-measure lines over the live camera feed.
 */
function createCylinderSegment(radius = 0.0036, color = COLOR_AMBER, opacity = 0.96) {
  const geom = new THREE.CylinderGeometry(radius, radius, 1, 10, 1, false);
  const mat = new THREE.MeshBasicMaterial({
    color,
    transparent: opacity < 1,
    opacity,
    depthTest: false,
  });
  const mesh = new THREE.Mesh(geom, mat);
  mesh.renderOrder = 10;
  return mesh;
}

function updateCylinderSegment(mesh, a, b) {
  _tmpVecA.set(a.x, a.y, a.z);
  _tmpVecB.set(b.x, b.y, b.z);
  _tmpVecDiff.subVectors(_tmpVecB, _tmpVecA);
  const len = _tmpVecDiff.length();

  if (len < 1e-4) {
    mesh.visible = false;
    return;
  }

  mesh.visible = true;
  mesh.position.copy(_tmpVecA).addScaledVector(_tmpVecDiff, 0.5);
  mesh.scale.set(1, len, 1);
  mesh.quaternion.setFromUnitVectors(UP_VEC, _tmpVecDiff.normalize());
}

function createPinMesh(isFirst = false) {
  const group = new THREE.Group();

  const outerRing = new THREE.Mesh(
    new THREE.SphereGeometry(isFirst ? 0.011 : 0.0095, 16, 16),
    new THREE.MeshBasicMaterial({ color: COLOR_DARK, depthTest: false })
  );
  outerRing.renderOrder = 11;

  const core = new THREE.Mesh(
    new THREE.SphereGeometry(isFirst ? 0.008 : 0.0068, 16, 16),
    new THREE.MeshBasicMaterial({ color: isFirst ? COLOR_AMBER : COLOR_WHITE, depthTest: false })
  );
  core.renderOrder = 12;

  group.add(outerRing, core);
  return group;
}

function createReticleMesh() {
  const group = new THREE.Group();
  group.matrixAutoUpdate = false;
  group.visible = false;

  const ringMat = new THREE.MeshBasicMaterial({
    color: COLOR_AMBER,
    side: THREE.DoubleSide,
    depthTest: false,
    transparent: true,
    opacity: 0.95,
  });

  const outerRing = new THREE.Mesh(new THREE.RingGeometry(0.022, 0.026, 36).rotateX(-Math.PI / 2), ringMat);
  outerRing.renderOrder = 20;

  const centerDot = new THREE.Mesh(
    new THREE.CircleGeometry(0.0045, 20).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ color: COLOR_WHITE, side: THREE.DoubleSide, depthTest: false })
  );
  centerDot.renderOrder = 21;

  // 4 subtle optical crosshair ticks
  const tickGeom = new THREE.PlaneGeometry(0.0022, 0.009).rotateX(-Math.PI / 2);
  const tickOffsets = [
    [0, 0, -0.014, 0],
    [0, 0, 0.014, 0],
    [-0.014, 0, 0, Math.PI / 2],
    [0.014, 0, 0, Math.PI / 2],
  ];
  for (const [x, y, z, rotY] of tickOffsets) {
    const tick = new THREE.Mesh(tickGeom, ringMat);
    tick.position.set(x, y, z);
    tick.rotation.y = rotY;
    tick.renderOrder = 20;
    group.add(tick);
  }

  group.add(outerRing, centerDot);
  group.userData.ringMat = ringMat;
  return group;
}

export class ARMeasureEngine {
  constructor(canvas, callbacks = {}) {
    this.canvas = canvas;
    this.onFrameUpdate = callbacks.onFrameUpdate || (() => {});
    this.onSessionEnd = callbacks.onSessionEnd || (() => {});
    this.onStateChange = callbacks.onStateChange || (() => {});

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: false,
      alpha: true,
      powerPreference: 'default',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(window.innerWidth, window.innerHeight, false);
    this.renderer.xr.enabled = true;
    this.renderer.xr.setFramebufferScaleFactor(0.8);

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(65, window.innerWidth / window.innerHeight, 0.02, 50);

    // Measurement state
    this.mode = 'free'; // 'free' | 'wall' | 'vertical' | 'plane'
    this.sessionType = null; // 'ar' | 'sim' | null
    this.xrSession = null;
    this._startingAR = false;
    this.hitTestSource = null;
    this.hitTestSourceRequested = false;
    this.hitTestEntityTypes = ['plane', 'point'];

    this.points = []; // Array<{ position, normal, camForwardXZ, anchor, pin }>
    this._pendingAnchorResolve = null;
    this.isClosed = false;
    this.lastHitResult = null;
    this.lastHitNormal = null;
    this.isFallbackTarget = false;
    this.currentTarget = null; // {x,y,z}
    this.currentSnap = { snapped: false, type: 'none', index: -1, point: null };
    this.trackingStatus = 'searching'; // 'locked' | 'searching' | 'lost'
    this.depthApiActive = false;

    // Lightweight diagnostic telemetry (exposed in optional on-screen DBG pill)
    this._diag = {
      frames: 0,
      fps: 0,
      _fpsFrames: 0,
      _fpsLastTime: performance.now(),
      poseOk: false,
      hits: 0,
      layer: '-',
      lastErr: '',
      ctxLost: false,
      anchorsOk: 0,
    };

    // Listen for WebGL context loss/restore
    this._onContextLost = (e) => {
      e.preventDefault();
      this._diag.ctxLost = true;
      this._diag.lastErr = 'webglcontextlost';
    };
    this._onContextRestored = () => {
      this._diag.ctxLost = false;
      this._diag.lastErr = 'webglcontextrestored';
    };
    canvas.addEventListener('webglcontextlost', this._onContextLost, false);
    canvas.addEventListener('webglcontextrestored', this._onContextRestored, false);

    // 3D scene groups
    this.reticle = createReticleMesh();
    this.scene.add(this.reticle);

    this.pinsGroup = new THREE.Group();
    this.linesGroup = new THREE.Group();
    this.polygonGroup = new THREE.Group();
    this.scene.add(this.pinsGroup, this.linesGroup, this.polygonGroup);

    this.liveLine = createCylinderSegment(0.0028, COLOR_AMBER, 0.78);
    this.liveLine.visible = false;
    this.scene.add(this.liveLine);

    this.verticalGuideLine = createCylinderSegment(0.002, COLOR_SKY, 0.5);
    this.verticalGuideLine.visible = false;
    this.scene.add(this.verticalGuideLine);

    // Reusable matrices & vectors
    this._viewProjMatrix = new THREE.Matrix4();
    this._camPos = new THREE.Vector3();
    this._camDir = new THREE.Vector3();
    this._tmpMat = new THREE.Matrix4();
    this._tmpPos = new THREE.Vector3();
    this._tmpNorm = new THREE.Vector3();
    this._tmpScale = new THREE.Vector3(1, 1, 1);

    // Simulator fields
    this.simGroup = null;
    this.simTargets = [];
    this.simRaycaster = new THREE.Raycaster();
    this.simPointer = new THREE.Vector2(0, 0);
    this.simYaw = -0.35;
    this.simPitch = -0.32;
    this.simDragging = false;
    this.simLastTouch = null;
    this.simRafId = null;

    this._handleResize = this._handleResize.bind(this);
    window.addEventListener('resize', this._handleResize);
  }

  static async checkSupport() {
    const isSecure = window.isSecureContext;
    if (!('xr' in navigator) || !navigator.xr) {
      return { supported: false, isSecure, reason: 'no-webxr' };
    }
    try {
      const supported = await navigator.xr.isSessionSupported('immersive-ar');
      return { supported, isSecure, reason: supported ? 'ok' : 'no-immersive-ar' };
    } catch {
      return { supported: false, isSecure, reason: 'check-error' };
    }
  }

  _handleResize() {
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    if (!this.xrSession) {
      this.renderer.setSize(w, h, false);
    }
  }

  setMode(mode) {
    this.mode =
      mode === 'wall' || mode === 'vertical' || mode === 'plane' ? mode : 'free';
    this.onStateChange(this.getSummaryState());
  }

  _orientReticleOnPlane(point, normal, colorHex) {
    this._tmpNorm.set(normal.x, normal.y, normal.z);
    if (this._tmpNorm.lengthSq() < 1e-6) {
      this._tmpNorm.set(0, 1, 0);
    } else {
      this._tmpNorm.normalize();
    }
    _tmpQuat.setFromUnitVectors(UP_VEC, this._tmpNorm);
    this._tmpPos.set(point.x, point.y, point.z);
    this.reticle.matrix.compose(this._tmpPos, _tmpQuat, this._tmpScale);
    this.reticle.visible = true;
    this.reticle.userData.ringMat.color.setHex(colorHex);
  }

  _resolveWallPlaneTarget() {
    if (this.points.length < 1 || this.isClosed) return false;
    const base = this.points[0];
    const second = this.points.length >= 2 ? this.points[1] : null;
    const wallNormal = computeWallNormal(base, second, this._camPos);
    const planePt = projectPlaneTarget(base.position, wallNormal, this._camPos, this._camDir, 12);
    if (!planePt) return false;

    const snap = findSnapTarget(
      planePt,
      this.points.map((pt) => pt.position)
    );
    this.currentSnap = snap;
    this.currentTarget = snap.point;
    this.lastHitNormal = wallNormal;
    this.isFallbackTarget = false;
    this.trackingStatus = 'locked';
    this._orientReticleOnPlane(
      snap.point,
      wallNormal,
      snap.snapped ? COLOR_EMERALD : COLOR_VIOLET
    );
    return true;
  }

  _resolveFreeFallbackTarget() {
    if (this.mode !== 'free' || this.points.length < 1 || this.isClosed) return false;
    const last = this.points[this.points.length - 1];
    const prev = this.points.length >= 2 ? this.points[this.points.length - 2] : null;

    let rawPt = null;
    let planeNormal = null;

    if (last.normal && Math.abs(last.normal.y) < 0.55) {
      // Last point was on a wall or vertical surface -> continue seamlessly along that wall
      const wallNorm = computeWallNormal(last, prev, this._camPos);
      rawPt = projectPlaneTarget(last.position, wallNorm, this._camPos, this._camDir, 12);
      planeNormal = wallNorm;
    } else {
      // Last point was on a floor/table -> continue horizontally while looking down,
      // or transition smoothly to a vertical wall plane when tilting up
      rawPt = projectHorizontalTarget(last.position, this._camPos, this._camDir);
      if (rawPt) {
        planeNormal = { x: 0, y: 1, z: 0 };
      } else {
        const wallNorm = computeWallNormal(last, prev, this._camPos);
        rawPt = projectPlaneTarget(last.position, wallNorm, this._camPos, this._camDir, 12);
        planeNormal = wallNorm;
      }
    }

    if (!rawPt || !planeNormal) return false;

    const snap = findSnapTarget(
      rawPt,
      this.points.map((pt) => pt.position)
    );
    this.currentSnap = snap;
    this.currentTarget = snap.point;
    this.lastHitNormal = planeNormal;
    this.isFallbackTarget = true;
    this.trackingStatus = 'locked';
    this._orientReticleOnPlane(
      snap.point,
      planeNormal,
      snap.snapped ? COLOR_EMERALD : COLOR_VIOLET
    );
    return true;
  }

  async startAR(overlayRoot) {
    if (this._startingAR || this.xrSession) return;
    this._startingAR = true;

    try {
      // Synchronous teardown BEFORE requestSession so Chrome preserves user gesture activation
      if (this.sessionType === 'sim') {
        this._teardownSimulatorScene();
        this.sessionType = null;
      }
      this.clearMeasurements();
      this.renderer.setAnimationLoop(null);
      this.renderer.xr.enabled = true;
      this.renderer.setClearColor(0x000000, 0);

      // Reset diagnostics
      this._diag.frames = 0;
      this._diag.fps = 0;
      this._diag._fpsFrames = 0;
      this._diag._fpsLastTime = performance.now();
      this._diag.poseOk = false;
      this._diag.hits = 0;
      this._diag.layer = '-';
      this._diag.lastErr = '';
      this._diag.anchorsOk = 0;

      const primaryInit = {
        requiredFeatures: ['hit-test'],
        optionalFeatures: ['dom-overlay', 'anchors'],
        domOverlay: { root: overlayRoot },
      };

      const minimalInit = {
        requiredFeatures: ['hit-test'],
        optionalFeatures: ['dom-overlay'],
        domOverlay: { root: overlayRoot },
      };

      let session;
      try {
        session = await navigator.xr.requestSession('immersive-ar', primaryInit);
      } catch (err) {
        if (err && (err.name === 'NotSupportedError' || err.name === 'TypeError')) {
          session = await navigator.xr.requestSession('immersive-ar', minimalInit);
        } else {
          throw err;
        }
      }

      const restoreLayers = forceClassicXRWebGLLayer(session);

      this.xrSession = session;
      this.sessionType = 'ar';
      this.hitTestSource = null;
      this.hitTestSourceRequested = false;
      this.depthApiActive = false;

      const onEnd = () => {
        session.removeEventListener('end', onEnd);
        if (this.xrSession === session) {
          this._cleanupARSession();
          this.onSessionEnd();
        }
      };
      session.addEventListener('end', onEnd);

      this.renderer.xr.setReferenceSpaceType('local');
      // Register animation loop BEFORE setSession so WebGLRenderer stops window.rAF on sessionstart
      // instead of running window.rAF alongside XRSession.requestAnimationFrame.
      this.renderer.setAnimationLoop((time, frame) => {
        this._onXRFrame(time, frame);
      });

      try {
        await this.renderer.xr.setSession(session);
        const baseLayer = this.renderer.xr.getBaseLayer();
        this._diag.layer = baseLayer?.constructor?.name || 'unknown';
      } catch (err) {
        this._diag.lastErr = err?.name || 'setSession-err';
        this._cleanupARSession();
        session.end().catch(() => {});
        throw err;
      } finally {
        restoreLayers();
      }

      this.onStateChange(this.getSummaryState());
    } finally {
      this._startingAR = false;
    }
  }

  _cleanupARSession() {
    this.renderer.setAnimationLoop(null);
    if (this.hitTestSource) {
      try {
        this.hitTestSource.cancel();
      } catch {
        // Ignore
      }
      this.hitTestSource = null;
    }
    this.hitTestSourceRequested = false;
    this._pendingAnchorResolve = null;
    this.xrSession = null;
    this.sessionType = null;
    this.lastHitResult = null;
    this.currentTarget = null;
    this.reticle.visible = false;
    this.liveLine.visible = false;
    this.verticalGuideLine.visible = false;
    this.clearMeasurements();
  }

  _onXRFrame(_timestamp, frame) {
    if (!frame || !this.xrSession || !this.renderer.xr.isPresenting) return;

    try {
      const now = performance.now();
      this._diag.frames += 1;
      this._diag._fpsFrames += 1;
      if (now - this._diag._fpsLastTime >= 1000) {
        this._diag.fps = Math.round(
          (this._diag._fpsFrames * 1000) / (now - this._diag._fpsLastTime)
        );
        this._diag._fpsFrames = 0;
        this._diag._fpsLastTime = now;
      }

      const activeSession = this.xrSession;
      const referenceSpace = this.renderer.xr.getReferenceSpace();
      if (!referenceSpace) return;

      // Request hit-test source once (try plane + point first, fallback to default plane)
      if (!this.hitTestSourceRequested) {
        this.hitTestSourceRequested = true;
        activeSession
          .requestReferenceSpace('viewer')
          .then((viewerSpace) => {
            if (this.xrSession !== activeSession) return null;
            return activeSession
              .requestHitTestSource({ space: viewerSpace, entityTypes: this.hitTestEntityTypes })
              .catch(() => activeSession.requestHitTestSource({ space: viewerSpace }));
          })
          .then((source) => {
            if (!source) return;
            if (this.xrSession !== activeSession) {
              try {
                source.cancel();
              } catch {
                // Ignore
              }
              return;
            }
            this.hitTestSource = source;
          })
          .catch((err) => {
            if (this.xrSession === activeSession) {
              this.trackingStatus = 'lost';
              this._diag.lastErr = err?.name || 'hitTestSource-err';
            }
          });
      }

      // CRITICAL (Three.js 0.170.0): WebXRManager only binds d.framebuffer when viewerPose !== null.
      // Never call renderer.render() when viewerPose is null, or we draw into the default canvas
      // framebuffer and stall the WebXR swapchain on Android Adreno GPUs.
      let viewerPose = null;
      try {
        viewerPose = frame.getViewerPose(referenceSpace);
      } catch (err) {
        this._diag.lastErr = err?.name || 'viewerPose-err';
        viewerPose = null;
      }

      this._diag.poseOk = Boolean(viewerPose);
      if (!viewerPose) {
        this.trackingStatus = 'searching';
        this.reticle.visible = false;
        this.currentTarget = null;
        this._emitFrameSnapshot(this.renderer.xr.getCamera());
        return;
      }

      // Update anchored points with refined ARCore poses
      let anchorsMoved = false;
      if (frame.trackedAnchors) {
        for (const item of this.points) {
          if (item.anchor && frame.trackedAnchors.has(item.anchor)) {
            try {
              const anchorPose = frame.getPose(item.anchor.anchorSpace, referenceSpace);
              if (anchorPose) {
                const p = anchorPose.transform.position;
                if (distance3D(item.position, p) > 0.002) {
                  item.position = { x: p.x, y: p.y, z: p.z };
                  item.pin.position.set(p.x, p.y, p.z);
                  anchorsMoved = true;
                }
              }
            } catch {
              // Skip transient anchor pose failures
            }
          }
        }
      }
      if (anchorsMoved) {
        this._rebuildStaticGeometry();
      }

      const xrCamera = this.renderer.xr.getCamera();
      const vp = viewerPose.transform.position;
      this._camPos.set(vp.x, vp.y, vp.z);
      const q = viewerPose.transform.orientation;
      _tmpQuat.set(q.x, q.y, q.z, q.w);
      this._camDir.set(0, 0, -1).applyQuaternion(_tmpQuat).normalize();

      this.lastHitResult = null;
      this.lastHitNormal = null;
      this.isFallbackTarget = false;
      this._diag.hits = 0;
      let targetFound = false;

      // Resolve any pending WebXR anchor within 1 frame (only valid inside XRFrame)
      if (this._pendingAnchorResolve && this.hitTestSource) {
        const itemRef = this._pendingAnchorResolve;
        this._pendingAnchorResolve = null;
        try {
          const anchorHits = frame.getHitTestResults(this.hitTestSource);
          if (anchorHits.length > 0 && typeof anchorHits[0].createAnchor === 'function') {
            anchorHits[0]
              .createAnchor()
              .then((anchor) => {
                if (this.points.includes(itemRef)) {
                  itemRef.anchor = anchor;
                  this._diag.anchorsOk += 1;
                } else if (typeof anchor.delete === 'function') {
                  anchor.delete();
                }
              })
              .catch(() => {
                // Anchor creation optional
              });
          }
        } catch {
          // Ignore transient anchor errors
        }
      }

      // 1. Constrained measurement modes (when >= 1 base point exists and polygon isn't closed)
      if (this.mode === 'vertical' && this.points.length >= 1 && !this.isClosed) {
        const base = this.points[this.points.length - 1].position;
        const verticalPt = projectVerticalTarget(base, this._camPos, this._camDir);
        if (verticalPt) {
          this.currentTarget = { x: verticalPt.x, y: verticalPt.y, z: verticalPt.z };
          this.currentSnap = { snapped: false, type: 'none', index: -1, point: this.currentTarget };
          this.trackingStatus = 'locked';
          targetFound = true;

          this.reticle.visible = true;
          this._tmpMat.makeTranslation(verticalPt.x, verticalPt.y, verticalPt.z);
          this.reticle.matrix.copy(this._tmpMat);
          this.reticle.userData.ringMat.color.setHex(COLOR_SKY);

          updateCylinderSegment(
            this.verticalGuideLine,
            { x: base.x, y: base.y - 0.15, z: base.z },
            { x: base.x, y: verticalPt.y + 0.25, z: base.z }
          );
        }
      } else if (this.mode === 'wall' && this.points.length >= 1 && !this.isClosed) {
        // Vertical 2D wall plane lock: measure width, height, diagonal, or wall area even on blank paint
        this.verticalGuideLine.visible = false;
        targetFound = this._resolveWallPlaneTarget();
      } else if (this.mode === 'plane' && this.points.length >= 1 && !this.isClosed) {
        // Horizontal plane-lock mode: intersect camera ray with y = points[0].y
        this.verticalGuideLine.visible = false;
        const base = this.points[0].position;
        const planePt = projectHorizontalTarget(base, this._camPos, this._camDir);
        if (planePt) {
          const snap = findSnapTarget(
            planePt,
            this.points.map((pt) => pt.position)
          );
          this.currentSnap = snap;
          this.currentTarget = snap.point;
          this.lastHitNormal = { x: 0, y: 1, z: 0 };
          this.trackingStatus = 'locked';
          targetFound = true;

          this.reticle.visible = true;
          this._tmpMat.makeTranslation(snap.point.x, snap.point.y, snap.point.z);
          this.reticle.matrix.copy(this._tmpMat);
          this.reticle.userData.ringMat.color.setHex(COLOR_EMERALD);
        }
      }

      // 2. Live ARCore hit-test (used for Point 1 in all modes, and for Livre mode whenever a surface is found)
      if (!targetFound) {
        this.verticalGuideLine.visible = false;
        if (this.hitTestSource) {
          try {
            const hits = frame.getHitTestResults(this.hitTestSource);
            this._diag.hits = hits.length;
            if (hits.length > 0) {
              const hit = hits[0];
              const pose = hit.getPose(referenceSpace);
              if (pose) {
                this.lastHitResult = hit;
                const rawPos = {
                  x: pose.transform.position.x,
                  y: pose.transform.position.y,
                  z: pose.transform.position.z,
                };

                // Extract surface normal (+Y column of WebXR hit pose matrix) oriented toward camera
                const m = pose.transform.matrix;
                let nx = m[4];
                let ny = m[5];
                let nz = m[6];
                const nLen = Math.hypot(nx, ny, nz);
                if (nLen > 1e-4) {
                  nx /= nLen;
                  ny /= nLen;
                  nz /= nLen;
                  const toCamX = this._camPos.x - rawPos.x;
                  const toCamY = this._camPos.y - rawPos.y;
                  const toCamZ = this._camPos.z - rawPos.z;
                  if (toCamX * nx + toCamY * ny + toCamZ * nz < 0) {
                    nx = -nx;
                    ny = -ny;
                    nz = -nz;
                  }
                  this.lastHitNormal = { x: nx, y: ny, z: nz };
                }

                const snap = !this.isClosed
                  ? findSnapTarget(
                      rawPos,
                      this.points.map((pt) => pt.position)
                    )
                  : { snapped: false, type: 'none', index: -1, point: rawPos };

                this.currentSnap = snap;
                this.currentTarget = snap.point;
                this.trackingStatus = 'locked';
                targetFound = true;

                this.reticle.visible = true;
                this.reticle.matrix.fromArray(pose.transform.matrix);
                if (snap.snapped) {
                  this.reticle.matrix.setPosition(snap.point.x, snap.point.y, snap.point.z);
                  this.reticle.userData.ringMat.color.setHex(COLOR_EMERALD);
                } else {
                  this.reticle.userData.ringMat.color.setHex(COLOR_AMBER);
                }
              }
            }
          } catch (err) {
            this._diag.lastErr = err?.name || 'hitTest-err';
          }
        }
      }

      // 3. Automatic off-surface continuation in Livre mode (never drop reticle when sliding onto a smooth wall!)
      if (!targetFound && this.mode === 'free' && this.points.length >= 1 && !this.isClosed) {
        targetFound = this._resolveFreeFallbackTarget();
      }

      if (!targetFound) {
        this.reticle.visible = false;
        this.currentTarget = null;
        this.currentSnap = { snapped: false, type: 'none', index: -1, point: null };
        this.trackingStatus = 'searching';
      }

      this._updateLivePreviewLine();
      this.renderer.render(this.scene, this.camera);
      this._emitFrameSnapshot(xrCamera);
    } catch (err) {
      this._diag.lastErr = err?.name || 'frame-err';
      console.warn('[ARMeasure] XR frame error:', err);
    }
  }

  /**
   * Built-in interactive 3D Studio Simulator so the user can test every
   * measurement feature on desktop or non-WebXR browsers immediately.
   */
  startSimulator() {
    this.stopSession();
    this.clearMeasurements();
    this.sessionType = 'sim';
    this.depthApiActive = false;
    this.renderer.xr.enabled = false;
    this.renderer.setSize(window.innerWidth, window.innerHeight, false);

    this._buildSimulatorScene();
    this._bindSimulatorControls();

    const loop = () => {
      if (this.sessionType !== 'sim') return;
      this.simRafId = requestAnimationFrame(loop);
      this._onSimulatorFrame();
    };
    this.simRafId = requestAnimationFrame(loop);
    this.onStateChange(this.getSummaryState());
  }

  _buildSimulatorScene() {
    this._teardownSimulatorScene();
    this.simGroup = new THREE.Group();
    this.simTargets = [];

    // Soft studio lighting
    const ambient = new THREE.AmbientLight(0xffffff, 0.8);
    const dir = new THREE.DirectionalLight(0xfff5e4, 0.9);
    dir.position.set(2.5, 4, 2);
    this.simGroup.add(ambient, dir);

    // Matte concrete-tone floor (6m x 6m)
    const floor = new THREE.Mesh(
      new THREE.PlaneGeometry(8, 8).rotateX(-Math.PI / 2),
      new THREE.MeshStandardMaterial({ color: 0x262930, roughness: 0.92 })
    );
    floor.position.y = 0;
    this.simGroup.add(floor);
    this.simTargets.push(floor);

    // Subtle 50 cm floor reference grid
    const grid = new THREE.GridHelper(6, 12, 0x3b404c, 0x313540);
    grid.position.y = 0.001;
    this.simGroup.add(grid);

    // Reference wooden table: exactly 1.20 m x 0.70 m x 0.75 m high
    const tableTop = new THREE.Mesh(
      new THREE.BoxGeometry(1.2, 0.04, 0.7),
      new THREE.MeshStandardMaterial({ color: 0x8d6e52, roughness: 0.72 })
    );
    tableTop.position.set(0, 0.75, -0.4);
    this.simGroup.add(tableTop);
    this.simTargets.push(tableTop);

    // Table legs
    const legGeo = new THREE.BoxGeometry(0.05, 0.73, 0.05);
    const legMat = new THREE.MeshStandardMaterial({ color: 0x1c1e24, roughness: 0.5 });
    for (const [lx, lz] of [
      [-0.55, -0.7],
      [0.55, -0.7],
      [-0.55, -0.1],
      [0.55, -0.1],
    ]) {
      const leg = new THREE.Mesh(legGeo, legMat);
      leg.position.set(lx, 0.365, lz);
      this.simGroup.add(leg);
    }

    // Reference parcel box on table: exactly 0.30 m x 0.20 m x 0.25 m
    const box = new THREE.Mesh(
      new THREE.BoxGeometry(0.3, 0.2, 0.25),
      new THREE.MeshStandardMaterial({ color: 0xc8a47c, roughness: 0.85 })
    );
    box.position.set(-0.22, 0.87, -0.42);
    this.simGroup.add(box);
    this.simTargets.push(box);

    // Back wall with a 2.10 m x 0.82 m doorway outline
    const wall = new THREE.Mesh(
      new THREE.PlaneGeometry(6, 3),
      new THREE.MeshStandardMaterial({ color: 0x323640, roughness: 0.95 })
    );
    wall.position.set(0, 1.5, -1.8);
    this.simGroup.add(wall);
    this.simTargets.push(wall);

    const doorFrame = new THREE.Mesh(
      new THREE.BoxGeometry(0.82, 2.1, 0.04),
      new THREE.MeshStandardMaterial({ color: 0x4b515f, roughness: 0.8 })
    );
    doorFrame.position.set(1.25, 1.05, -1.78);
    this.simGroup.add(doorFrame);
    this.simTargets.push(doorFrame);

    this.scene.background = new THREE.Color(0x16181d);
    this.scene.add(this.simGroup);

    // Initial eye-level camera looking at the table
    this.simYaw = -0.12;
    this.simPitch = -0.35;
    this.camera.position.set(0.25, 1.48, 1.35);
    this._updateSimCamera();
  }

  _updateSimCamera() {
    const euler = new THREE.Euler(this.simPitch, this.simYaw, 0, 'YXZ');
    this.camera.quaternion.setFromEuler(euler);
    this.camera.updateMatrixWorld(true);
  }

  _bindSimulatorControls() {
    this._onSimPointerDown = (e) => {
      if (e.target.closest('button, input, select, .history-drawer')) return;
      this.simDragging = true;
      this.simLastTouch = { x: e.clientX, y: e.clientY };
    };
    this._onSimPointerMove = (e) => {
      if (!this.simDragging || !this.simLastTouch) return;
      const dx = e.clientX - this.simLastTouch.x;
      const dy = e.clientY - this.simLastTouch.y;
      this.simLastTouch = { x: e.clientX, y: e.clientY };
      this.simYaw -= dx * 0.0042;
      this.simPitch = Math.max(-1.25, Math.min(0.9, this.simPitch - dy * 0.0042));
      this._updateSimCamera();
    };
    this._onSimPointerUp = () => {
      this.simDragging = false;
      this.simLastTouch = null;
    };

    window.addEventListener('pointerdown', this._onSimPointerDown);
    window.addEventListener('pointermove', this._onSimPointerMove);
    window.addEventListener('pointerup', this._onSimPointerUp);
  }

  _unbindSimulatorControls() {
    if (this._onSimPointerDown) {
      window.removeEventListener('pointerdown', this._onSimPointerDown);
      window.removeEventListener('pointermove', this._onSimPointerMove);
      window.removeEventListener('pointerup', this._onSimPointerUp);
      this._onSimPointerDown = null;
    }
  }

  _teardownSimulatorScene() {
    if (this.simRafId) {
      cancelAnimationFrame(this.simRafId);
      this.simRafId = null;
    }
    this._unbindSimulatorControls();
    if (this.simGroup) {
      this.scene.remove(this.simGroup);
      this.simGroup = null;
      this.simTargets = [];
    }
    this.scene.background = null;
  }

  _onSimulatorFrame() {
    this.camera.getWorldPosition(this._camPos);
    this.camera.getWorldDirection(this._camDir);
    this.lastHitNormal = null;
    this.isFallbackTarget = false;

    let targetFound = false;

    if (this.mode === 'vertical' && this.points.length >= 1 && !this.isClosed) {
      const base = this.points[this.points.length - 1].position;
      const verticalPt = projectVerticalTarget(base, this._camPos, this._camDir);
      if (verticalPt) {
        this.currentTarget = { x: verticalPt.x, y: verticalPt.y, z: verticalPt.z };
        this.currentSnap = { snapped: false, type: 'none', index: -1, point: this.currentTarget };
        this.trackingStatus = 'locked';
        targetFound = true;

        this.reticle.visible = true;
        this._tmpMat.makeTranslation(verticalPt.x, verticalPt.y, verticalPt.z);
        this.reticle.matrix.copy(this._tmpMat);
        this.reticle.userData.ringMat.color.setHex(COLOR_SKY);

        updateCylinderSegment(
          this.verticalGuideLine,
          { x: base.x, y: base.y - 0.15, z: base.z },
          { x: base.x, y: verticalPt.y + 0.25, z: base.z }
        );
      }
    } else if (this.mode === 'wall' && this.points.length >= 1 && !this.isClosed) {
      this.verticalGuideLine.visible = false;
      targetFound = this._resolveWallPlaneTarget();
    } else if (this.mode === 'plane' && this.points.length >= 1 && !this.isClosed) {
      this.verticalGuideLine.visible = false;
      const base = this.points[0].position;
      const planePt = projectHorizontalTarget(base, this._camPos, this._camDir);
      if (planePt) {
        const snap = findSnapTarget(
          planePt,
          this.points.map((pt) => pt.position)
        );
        this.currentSnap = snap;
        this.currentTarget = snap.point;
        this.lastHitNormal = { x: 0, y: 1, z: 0 };
        this.trackingStatus = 'locked';
        targetFound = true;

        this.reticle.visible = true;
        this._tmpMat.makeTranslation(snap.point.x, snap.point.y, snap.point.z);
        this.reticle.matrix.copy(this._tmpMat);
        this.reticle.userData.ringMat.color.setHex(COLOR_EMERALD);
      }
    }

    if (!targetFound) {
      this.verticalGuideLine.visible = false;
      this.simRaycaster.setFromCamera(this.simPointer, this.camera);
      const intersects = this.simRaycaster.intersectObjects(this.simTargets, false);
      if (intersects.length > 0) {
        const hit = intersects[0];
        const rawPos = { x: hit.point.x, y: hit.point.y, z: hit.point.z };
        const snap = !this.isClosed
          ? findSnapTarget(
              rawPos,
              this.points.map((pt) => pt.position)
            )
          : { snapped: false, type: 'none', index: -1, point: rawPos };

        this.currentSnap = snap;
        this.currentTarget = snap.point;
        this.trackingStatus = 'locked';
        targetFound = true;

        const normal = hit.face
          ? hit.face.normal.clone().transformDirection(hit.object.matrixWorld).normalize()
          : UP_VEC.clone();
        this.lastHitNormal = { x: normal.x, y: normal.y, z: normal.z };
        this._orientReticleOnPlane(
          snap.point,
          this.lastHitNormal,
          snap.snapped ? COLOR_EMERALD : COLOR_AMBER
        );
      }
    }

    if (!targetFound && this.mode === 'free' && this.points.length >= 1 && !this.isClosed) {
      targetFound = this._resolveFreeFallbackTarget();
    }

    if (!targetFound) {
      this.reticle.visible = false;
      this.currentTarget = null;
      this.currentSnap = { snapped: false, type: 'none', index: -1, point: null };
      this.trackingStatus = 'searching';
    }

    this._updateLivePreviewLine();
    this.renderer.render(this.scene, this.camera);
    this._emitFrameSnapshot(this.camera);
  }

  _updateLivePreviewLine() {
    if (this.currentTarget && this.points.length >= 1 && !this.isClosed) {
      const last = this.points[this.points.length - 1].position;
      updateCylinderSegment(this.liveLine, last, this.currentTarget);
      if (this.currentSnap.snapped || this.mode === 'plane') {
        this.liveLine.material.color.setHex(COLOR_EMERALD);
      } else if (this.mode === 'wall' || this.isFallbackTarget) {
        this.liveLine.material.color.setHex(COLOR_VIOLET);
      } else if (this.mode === 'vertical') {
        this.liveLine.material.color.setHex(COLOR_SKY);
      } else {
        this.liveLine.material.color.setHex(COLOR_AMBER);
      }
    } else {
      this.liveLine.visible = false;
    }
  }

  /**
   * Places a new measurement point at the current reticle position,
   * or closes the polygon if magnetically snapped to point 0.
   */
  async addPoint() {
    if (!this.currentTarget) return { action: 'none' };

    // If a closed polygon is already finished, starting a new tap clears & begins fresh
    if (this.isClosed) {
      this.clearMeasurements();
    }

    // Close polygon if snapped to point 0
    if (this.currentSnap.snapped && this.currentSnap.type === 'close-polygon' && this.points.length >= 3) {
      this.isClosed = true;
      this._rebuildStaticGeometry();
      this.onStateChange(this.getSummaryState());
      return { action: 'closed-polygon' };
    }

    const pos = { ...this.currentTarget };
    const pin = createPinMesh(this.points.length === 0);
    pin.position.set(pos.x, pos.y, pos.z);
    this.pinsGroup.add(pin);

    const fLen = Math.hypot(this._camDir.x, this._camDir.z);
    const camForwardXZ =
      fLen > 1e-4 ? { x: this._camDir.x / fLen, z: this._camDir.z / fLen } : { x: 0, z: -1 };
    const normal = this.lastHitNormal ? { ...this.lastHitNormal } : null;

    const item = { position: pos, normal, camForwardXZ, anchor: null, pin };
    this.points.push(item);

    // Queue native WebXR anchor creation to execute safely inside the next XRFrame
    if (this.sessionType === 'ar' && (this.mode === 'free' || this.points.length === 1)) {
      this._pendingAnchorResolve = item;
    }

    this._rebuildStaticGeometry();
    this.onStateChange(this.getSummaryState());
    return { action: 'added-point', count: this.points.length };
  }

  undo() {
    if (this.isClosed) {
      this.isClosed = false;
      this._rebuildStaticGeometry();
      this.onStateChange(this.getSummaryState());
      return true;
    }
    const removed = this.points.pop();
    if (!removed) return false;
    if (removed.anchor && typeof removed.anchor.delete === 'function') {
      try {
        removed.anchor.delete();
      } catch {
        // Ignore
      }
    }
    this.pinsGroup.remove(removed.pin);
    this._rebuildStaticGeometry();
    this.onStateChange(this.getSummaryState());
    return true;
  }

  clearMeasurements() {
    for (const item of this.points) {
      if (item.anchor && typeof item.anchor.delete === 'function') {
        try {
          item.anchor.delete();
        } catch {
          // Ignore
        }
      }
    }
    this.points = [];
    this.isClosed = false;
    this._clearGroup(this.pinsGroup);
    this._clearGroup(this.linesGroup);
    this._clearGroup(this.polygonGroup);
    this.liveLine.visible = false;
    this.verticalGuideLine.visible = false;
    this.onStateChange(this.getSummaryState());
  }

  _clearGroup(group) {
    while (group.children.length > 0) {
      const child = group.children[0];
      group.remove(child);
      if (child.geometry) child.geometry.dispose();
      if (child.material) {
        if (Array.isArray(child.material)) child.material.forEach((m) => m.dispose());
        else child.material.dispose();
      }
    }
  }

  _rebuildStaticGeometry() {
    this._clearGroup(this.linesGroup);
    this._clearGroup(this.polygonGroup);

    const rawPoints = this.points.map((p) => p.position);
    const { segments } = computePathMetrics(rawPoints, this.isClosed);

    for (const seg of segments) {
      const lineColor = this.isClosed ? COLOR_EMERALD : COLOR_AMBER;
      const mesh = createCylinderSegment(0.0036, lineColor, 0.96);
      updateCylinderSegment(mesh, rawPoints[seg.fromIndex], rawPoints[seg.toIndex]);
      this.linesGroup.add(mesh);
    }

    // Build translucent 3D polygon fill when closed
    if (this.isClosed && rawPoints.length >= 3) {
      const poly = computePolygonArea3D(rawPoints);
      if (poly && poly.area > 1e-5) {
        const vertices = [];
        const p0 = rawPoints[0];
        for (let i = 1; i < rawPoints.length - 1; i++) {
          const p1 = rawPoints[i];
          const p2 = rawPoints[i + 1];
          vertices.push(p0.x, p0.y, p0.z, p1.x, p1.y, p1.z, p2.x, p2.y, p2.z);
        }
        const geom = new THREE.BufferGeometry();
        geom.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
        const mat = new THREE.MeshBasicMaterial({
          color: COLOR_EMERALD,
          transparent: true,
          opacity: 0.22,
          side: THREE.DoubleSide,
          depthWrite: false,
        });
        const fill = new THREE.Mesh(geom, mat);
        fill.renderOrder = 5;
        this.polygonGroup.add(fill);
      }
    }
  }

  getSummaryState() {
    const rawPoints = this.points.map((p) => p.position);
    const { segments, total } = computePathMetrics(rawPoints, this.isClosed);
    const poly = this.isClosed && rawPoints.length >= 3 ? computePolygonArea3D(rawPoints) : null;

    return {
      sessionType: this.sessionType,
      mode: this.mode,
      pointCount: rawPoints.length,
      isClosed: this.isClosed,
      segmentsMeters: segments.map((s) => s.distance),
      totalMeters: total,
      areaSqMeters: poly ? poly.area : null,
      depthApiActive: this.depthApiActive,
    };
  }

  _emitFrameSnapshot(activeCamera) {
    // Use the active camera's projection * view matrix to project 3D labels onto DOM overlay
    const cam =
      activeCamera.isArrayCamera && activeCamera.cameras.length > 0
        ? activeCamera.cameras[0]
        : activeCamera;

    this._viewProjMatrix.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
    const vp = this._viewProjMatrix.elements;
    const width = window.innerWidth;
    const height = window.innerHeight;

    const rawPoints = this.points.map((p) => p.position);
    const { segments, total } = computePathMetrics(rawPoints, this.isClosed);

    const projectedSegments = segments.map((seg, idx) => {
      const screen = projectWorldToScreen(seg.midpoint, vp, width, height);
      return {
        id: `seg-${idx}`,
        distance: seg.distance,
        x: screen.x,
        y: screen.y,
        visible: screen.visible,
        isClosed: this.isClosed,
      };
    });

    let liveSegment = null;
    if (this.currentTarget && rawPoints.length >= 1 && !this.isClosed) {
      const last = rawPoints[rawPoints.length - 1];
      const dist = distance3D(last, this.currentTarget);
      const mid = midpoint3D(last, this.currentTarget);
      const screen = projectWorldToScreen(mid, vp, width, height);
      liveSegment = {
        distance: dist,
        x: screen.x,
        y: screen.y,
        visible: screen.visible,
        snapped: this.currentSnap.snapped,
        vertical: this.mode === 'vertical',
        wall: this.mode === 'wall' || this.isFallbackTarget,
      };
    }

    let areaLabel = null;
    if (this.isClosed && rawPoints.length >= 3) {
      const poly = computePolygonArea3D(rawPoints);
      if (poly) {
        const screen = projectWorldToScreen(poly.centroid, vp, width, height);
        areaLabel = {
          area: poly.area,
          perimeter: total,
          x: screen.x,
          y: screen.y,
          visible: screen.visible,
        };
      }
    }

    const cameraToTargetMeters = this.currentTarget
      ? distance3D(this._camPos, this.currentTarget)
      : null;

    this.onFrameUpdate({
      trackingStatus: this.trackingStatus,
      cameraToTargetMeters,
      canPlacePoint: Boolean(this.currentTarget),
      isSnappedToClose: Boolean(this.currentSnap.snapped && this.currentSnap.type === 'close-polygon'),
      isFallbackTarget: this.isFallbackTarget,
      isClosed: this.isClosed,
      mode: this.mode,
      pointCount: rawPoints.length,
      totalMeters: total,
      segments: projectedSegments,
      liveSegment,
      areaLabel,
      diag: this._diag,
    });
  }

  async stopSession() {
    if (this.xrSession) {
      const s = this.xrSession;
      try {
        await s.end();
      } catch {
        this._cleanupARSession();
      }
    }
    if (this.sessionType === 'sim') {
      this._teardownSimulatorScene();
      this.sessionType = null;
      this.clearMeasurements();
      this.onSessionEnd();
    }
  }
}
