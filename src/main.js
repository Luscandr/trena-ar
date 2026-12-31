/**
 * Main application entry point: detects browser AR capability, wires controls,
 * manages Firebase Auth (deferred Google Sign-In on save) + Firestore history,
 * and registers the offline Service Worker.
 */

import {
  auth,
  getStandaloneAuthUrl,
  isEmbeddedWebview,
  onAuthStateChanged,
  signInWithGoogle,
  signOutUser,
} from './firebase.js';
import { SUPPORTED_UNITS, formatArea, formatLength } from './geometry.js';
import {
  DEFAULT_PREFS,
  clearAllMeasurements,
  createMeasurement,
  deleteMeasurement,
  saveUserPrefs,
  subscribeMeasurements,
  subscribeUserPrefs,
} from './storage.js';
import { UIOverlayController } from './ui-overlay.js';
import { ARMeasureEngine } from './xr-engine.js';

const elements = {
  canvas: document.getElementById('xr-canvas'),
  startScreen: document.getElementById('start-screen'),
  arOverlay: document.getElementById('ar-overlay'),
  compatDot: document.getElementById('compat-dot'),
  compatText: document.getElementById('compat-text'),
  compatHint: document.getElementById('compat-hint'),
  btnStartAR: document.getElementById('btn-start-ar'),
  btnStartSim: document.getElementById('btn-start-sim'),
  unitButtons: Array.from(document.querySelectorAll('[data-unit]')),
  scaleSlider: document.getElementById('scale-slider'),
  scaleReadout: document.getElementById('scale-readout'),
  btnResetScale: document.getElementById('btn-reset-scale'),
  authSignedOut: document.getElementById('auth-signed-out'),
  authSignedIn: document.getElementById('auth-signed-in'),
  authUserEmail: document.getElementById('auth-user-email'),
  btnSignIn: document.getElementById('btn-sign-in'),
  btnSignOut: document.getElementById('btn-sign-out'),
  openBrowserFallback: document.getElementById('open-browser-fallback'),
  historyList: document.getElementById('history-list'),
  historyCount: document.getElementById('history-count'),
  btnClearHistory: document.getElementById('btn-clear-history'),
  // AR HUD elements
  btnExit: document.getElementById('btn-exit-ar'),
  trackingDot: document.getElementById('tracking-dot'),
  liveDistanceValue: document.getElementById('live-distance-value'),
  hudUnitBtn: document.getElementById('btn-hud-unit'),
  hudDebugBtn: document.getElementById('btn-hud-debug'),
  debugPanel: document.getElementById('debug-panel'),
  btnModeToggle: document.getElementById('btn-mode-toggle'),
  btnModeLabel: document.getElementById('btn-mode-label'),
  simHint: document.getElementById('sim-hint'),
  guidanceBanner: document.getElementById('guidance-banner'),
  totalSummary: document.getElementById('total-summary'),
  totalSummaryLabel: document.getElementById('total-summary-label'),
  totalSummaryValue: document.getElementById('total-summary-value'),
  labelsLayer: document.getElementById('labels-layer'),
  liveChip: document.getElementById('live-chip'),
  areaChip: document.getElementById('area-chip'),
  btnUndo: document.getElementById('btn-undo'),
  btnClear: document.getElementById('btn-clear'),
  btnAddPoint: document.getElementById('btn-add-point'),
  btnSave: document.getElementById('btn-save'),
  toast: document.getElementById('toast'),
};

let prefs = { ...DEFAULT_PREFS };
let history = [];
let currentUser = null;
let unsubMeasurements = null;
let unsubPrefs = null;
let prefsSaveTimer = null;

const ui = new UIOverlayController(elements);
const engine = new ARMeasureEngine(elements.canvas, {
  onFrameUpdate: (snapshot) => ui.updateFrame(snapshot),
  onStateChange: (summary) => ui.updateSessionControls(summary),
  onSessionEnd: () => {
    ui.setActiveView('start');
    refreshHistoryUI();
  },
});

function vibrate(ms = 16) {
  if (prefs.haptics && typeof navigator.vibrate === 'function') {
    try {
      navigator.vibrate(ms);
    } catch {
      // Ignore
    }
  }
}

function showExternalBrowserFallback(standaloneUrl) {
  if (!elements.openBrowserFallback) return;
  elements.openBrowserFallback.href = standaloneUrl || getStandaloneAuthUrl();
  elements.openBrowserFallback.classList.remove('hidden');
}

function hideExternalBrowserFallback() {
  if (!elements.openBrowserFallback) return;
  elements.openBrowserFallback.classList.add('hidden');
}

function applyPrefsUI() {
  ui.setFormatting(prefs.unit, prefs.scaleFactor);
  for (const btn of elements.unitButtons) {
    const active = btn.dataset.unit === prefs.unit;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-pressed', String(active));
  }
  elements.scaleSlider.value = String(prefs.scaleFactor);
  const pct = ((prefs.scaleFactor - 1) * 100).toFixed(1);
  elements.scaleReadout.textContent = `${prefs.scaleFactor.toFixed(3)}× (${Number(pct) >= 0 ? '+' : ''}${pct}%)`;
  ui.updateSessionControls(engine.getSummaryState());
  refreshHistoryUI();
}

function scheduleSavePrefs() {
  if (!currentUser) return;
  clearTimeout(prefsSaveTimer);
  const uid = currentUser.uid;
  const snapshot = { ...prefs };
  prefsSaveTimer = setTimeout(() => {
    saveUserPrefs(uid, snapshot).catch(() => {});
  }, 350);
}

function refreshHistoryUI() {
  if (!currentUser) {
    elements.historyCount.textContent = '0';
    elements.btnClearHistory.classList.add('hidden');
    elements.historyList.innerHTML =
      '<p class="history-empty">Entre com sua conta Google para sincronizar e salvar suas medições com segurança.</p>';
    return;
  }

  ui.renderHistory(history, {
    onCopy: async (text) => {
      try {
        await navigator.clipboard.writeText(text);
        ui.showToast('Medida copiada');
      } catch {
        ui.showToast(text);
      }
    },
    onDelete: async (id) => {
      try {
        await deleteMeasurement(id);
        ui.showToast('Item removido');
      } catch {
        ui.showToast('Erro ao remover item');
      }
    },
  });
}

function detachUserListeners() {
  if (unsubMeasurements) {
    unsubMeasurements();
    unsubMeasurements = null;
  }
  if (unsubPrefs) {
    unsubPrefs();
    unsubPrefs = null;
  }
}

onAuthStateChanged(auth, (user) => {
  detachUserListeners();
  currentUser = user;

  if (user) {
    hideExternalBrowserFallback();
    elements.authSignedOut.classList.add('hidden');
    elements.authSignedIn.classList.remove('hidden');
    elements.authUserEmail.textContent = user.email || user.displayName || 'Conectado';

    unsubMeasurements = subscribeMeasurements(user.uid, (items) => {
      history = items;
      refreshHistoryUI();
    });

    unsubPrefs = subscribeUserPrefs(user.uid, (remotePrefs) => {
      prefs = { ...remotePrefs };
      applyPrefsUI();
    });
  } else {
    history = [];
    elements.authSignedIn.classList.add('hidden');
    elements.authSignedOut.classList.remove('hidden');
    if (isEmbeddedWebview()) {
      showExternalBrowserFallback(getStandaloneAuthUrl());
    }
    refreshHistoryUI();
  }
});

async function ensureSignedIn() {
  if (auth.currentUser) return auth.currentUser;
  const result = await signInWithGoogle();
  if (result.redirecting) return null;
  if (result.user) {
    hideExternalBrowserFallback();
    return result.user;
  }
  if (result.needsExternalBrowser) {
    showExternalBrowserFallback(result.standaloneUrl);
    ui.showToast('Abra em uma aba do navegador para entrar com Google');
  } else {
    ui.showToast('Login com Google cancelado');
  }
  return null;
}

async function initCompatCheck() {
  const status = await ARMeasureEngine.checkSupport();
  elements.compatDot.classList.remove('status-locked', 'status-searching', 'status-lost');

  if (status.supported) {
    elements.compatDot.classList.add('status-locked');
    elements.compatText.textContent = 'Câmera AR pronta neste aparelho';
    elements.compatHint.textContent = 'Pronto para medir direto no navegador, sem instalar app';
    elements.btnStartAR.disabled = false;
  } else if (!status.isSecure) {
    elements.compatDot.classList.add('status-lost');
    elements.compatText.textContent = 'Conexão segura (HTTPS) necessária para AR';
    elements.compatHint.textContent =
      'Abra este endereço em HTTPS no Chrome do celular, ou teste o Simulador 3D abaixo.';
    elements.btnStartAR.disabled = true;
  } else {
    elements.compatDot.classList.add('status-searching');
    elements.compatText.textContent = 'Câmera AR indisponível neste navegador';
    elements.compatHint.textContent =
      'Use o Google Chrome (ou Samsung Internet) no Galaxy S25+ para AR real, ou experimente o Simulador 3D.';
    elements.btnStartAR.disabled = true;
  }
}

// Start-screen actions
elements.btnStartAR.addEventListener('click', async () => {
  try {
    await engine.startAR(elements.arOverlay);
    ui.setActiveView('session', 'ar');
    vibrate(20);
  } catch (err) {
    ui.setActiveView('start');
    const msg =
      err?.name === 'NotAllowedError'
        ? 'Permissão de câmera negada.'
        : `Não foi possível iniciar a câmera AR${err?.name ? ` (${err.name})` : ''}.`;
    ui.showToast(msg);
    console.error('[ARMeasure] Failed to start AR session:', err);
  }
});

elements.btnStartSim.addEventListener('click', () => {
  ui.setActiveView('session', 'sim');
  engine.startSimulator();
  ui.showToast('Arraste a tela para mirar · Toque em + para medir');
});

elements.btnSignIn.addEventListener('click', async () => {
  const user = await ensureSignedIn();
  if (user) {
    ui.showToast('Conectado com Google');
  }
});

elements.btnSignOut.addEventListener('click', async () => {
  await signOutUser();
  ui.showToast('Sessão encerrada');
});

for (const btn of elements.unitButtons) {
  btn.addEventListener('click', () => {
    prefs.unit = btn.dataset.unit;
    applyPrefsUI();
    scheduleSavePrefs();
  });
}

elements.scaleSlider.addEventListener('input', () => {
  prefs.scaleFactor = Number(elements.scaleSlider.value);
  applyPrefsUI();
  scheduleSavePrefs();
});

elements.btnResetScale.addEventListener('click', () => {
  prefs.scaleFactor = 1.0;
  applyPrefsUI();
  scheduleSavePrefs();
  ui.showToast('Escala restaurada (1.000×)');
});

elements.btnClearHistory.addEventListener('click', async () => {
  if (!currentUser) return;
  try {
    await clearAllMeasurements(currentUser.uid);
    ui.showToast('Histórico limpo');
  } catch {
    ui.showToast('Erro ao limpar histórico');
  }
});

// HUD controls (prevent touch propagation to underlying WebXR select events)
elements.arOverlay.addEventListener('beforexrselect', (e) => {
  if (e.target.closest('button, .hud-top, .hud-bottom')) {
    e.preventDefault();
  }
});

elements.btnExit.addEventListener('click', () => {
  engine.stopSession();
});

elements.hudUnitBtn.addEventListener('click', () => {
  const idx = SUPPORTED_UNITS.indexOf(prefs.unit);
  prefs.unit = SUPPORTED_UNITS[(idx + 1) % SUPPORTED_UNITS.length];
  applyPrefsUI();
  scheduleSavePrefs();
  vibrate(10);
});

if (elements.hudDebugBtn && elements.debugPanel) {
  elements.hudDebugBtn.addEventListener('click', () => {
    elements.debugPanel.classList.toggle('hidden');
  });
}

const MODE_ORDER = ['free', 'wall', 'vertical', 'plane'];
const MODE_TOASTS = {
  free: 'Modo Livre: detecta superfícies com continuidade automática',
  wall: 'Modo Parede: trava plano vertical p/ largura, altura e área',
  vertical: 'Modo Vertical: altura pura (chão ao teto)',
  plane: 'Modo Plano: trava na altura do 1º ponto (chão/mesa)',
};

elements.btnModeToggle.addEventListener('click', () => {
  const idx = MODE_ORDER.indexOf(engine.mode);
  const next = MODE_ORDER[(idx + 1) % MODE_ORDER.length];
  engine.setMode(next);
  vibrate(12);
  ui.showToast(MODE_TOASTS[next]);
});

elements.btnAddPoint.addEventListener('click', async () => {
  const result = await engine.addPoint();
  if (result.action === 'added-point') {
    vibrate(18);
  } else if (result.action === 'closed-polygon') {
    vibrate([22, 45, 22]);
    ui.showToast('Área calculada!');
  }
});

elements.btnUndo.addEventListener('click', () => {
  if (engine.undo()) {
    vibrate(12);
  }
});

elements.btnClear.addEventListener('click', () => {
  engine.clearMeasurements();
  vibrate(15);
  ui.showToast('Medição limpa');
});

elements.btnSave.addEventListener('click', async () => {
  const summary = engine.getSummaryState();
  if (summary.segmentsMeters.length === 0) return;

  const user = await ensureSignedIn();
  if (!user) return;

  try {
    await createMeasurement({
      mode: summary.mode,
      isClosed: summary.isClosed,
      segmentsMeters: summary.segmentsMeters,
      totalMeters: summary.totalMeters,
      areaSqMeters: summary.areaSqMeters,
    });
    vibrate(25);
    const label =
      summary.isClosed && summary.areaSqMeters != null
        ? formatArea(summary.areaSqMeters, prefs.unit, prefs.scaleFactor)
        : formatLength(summary.totalMeters, prefs.unit, prefs.scaleFactor);
    ui.showToast(`Salvo: ${label}`);
  } catch {
    ui.showToast('Não foi possível salvar a medição');
  }
});

// Register PWA Service Worker for offline use & automatic updates when idle
if ('serviceWorker' in navigator && window.isSecureContext) {
  let refreshing = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (refreshing || engine.sessionType || engine._startingAR) return;
    refreshing = true;
    window.location.reload();
  });

  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register('./sw.js')
      .then((reg) => reg.update().catch(() => {}))
      .catch((err) => {
        console.warn('[ARMeasure] ServiceWorker registration skipped:', err);
      });
  });
}

applyPrefsUI();
initCompatCheck();
