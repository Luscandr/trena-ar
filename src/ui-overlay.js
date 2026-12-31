/**
 * Manages the AR DOM Overlay (3D->2D projected measurement chips, live camera distance,
 * tracking guidance, mode/unit indicators) and the start-screen history list.
 */

import { formatArea, formatLength } from './geometry.js';

export class UIOverlayController {
  constructor(elements) {
    this.el = elements;
    this.unit = 'cm';
    this.scaleFactor = 1.0;
    this._segmentChipPool = new Map();
    this._toastTimer = null;
    this._lastHud = {
      status: '',
      distVal: '',
      guidance: '',
      guidanceSnap: false,
      canPlace: null,
      btnSnap: false,
      btnVertical: false,
      btnWall: false,
      liveVisible: false,
      liveText: '',
      liveClass: '',
      areaVisible: false,
      areaText: '',
      lastDiagAt: 0,
    };
  }

  setFormatting(unit, scaleFactor) {
    this.unit = unit;
    this.scaleFactor = scaleFactor;
    if (this.el.hudUnitBtn) {
      this.el.hudUnitBtn.textContent = unit.toUpperCase();
    }
    this._lastHud.distVal = '';
    this._lastHud.liveText = '';
    this._lastHud.areaText = '';
  }

  setActiveView(viewName, sessionType = null) {
    const isSession = viewName === 'session';
    this.el.startScreen.classList.toggle('hidden', isSession);
    this.el.arOverlay.classList.toggle('hidden', !isSession);
    this.el.arOverlay.dataset.sessionType = sessionType || '';
    document.documentElement.classList.toggle('ar-active', isSession && sessionType === 'ar');
    if (this.el.simHint) {
      this.el.simHint.classList.toggle('hidden', sessionType !== 'sim');
    }
    if (!isSession) {
      this._clearAllProjectedLabels();
      if (this.el.debugPanel) {
        this.el.debugPanel.classList.add('hidden');
      }
    }
  }

  updateSessionControls(summary) {
    const hasPoints = summary.pointCount > 0;
    const hasMeasure = summary.segmentsMeters.length > 0;

    this.el.btnUndo.disabled = !hasPoints;
    this.el.btnClear.disabled = !hasPoints;
    this.el.btnSave.disabled = !hasMeasure;

    // Mode pill visual state (Livre -> Parede -> Vertical -> Plano)
    const isWall = summary.mode === 'wall';
    const isVertical = summary.mode === 'vertical';
    const isPlane = summary.mode === 'plane';
    this.el.btnModeToggle.classList.toggle('is-wall', isWall);
    this.el.btnModeToggle.classList.toggle('is-vertical', isVertical);
    this.el.btnModeToggle.classList.toggle('is-plane', isPlane);
    this.el.btnModeToggle.setAttribute('aria-pressed', String(isWall || isVertical || isPlane));
    this.el.btnModeLabel.textContent = isWall
      ? 'Parede'
      : isVertical
        ? 'Vertical'
        : isPlane
          ? 'Plano'
          : 'Livre';

    // Total bar summary when >= 2 points
    if (hasMeasure) {
      this.el.totalSummary.classList.remove('hidden');
      if (summary.isClosed && summary.areaSqMeters != null) {
        this.el.totalSummaryLabel.textContent = 'Área / Perímetro';
        this.el.totalSummaryValue.textContent = `${formatArea(
          summary.areaSqMeters,
          this.unit,
          this.scaleFactor
        )} · ${formatLength(summary.totalMeters, this.unit, this.scaleFactor)}`;
      } else {
        this.el.totalSummaryLabel.textContent =
          summary.segmentsMeters.length > 1 ? 'Total acumulado' : 'Medida';
        this.el.totalSummaryValue.textContent = formatLength(
          summary.totalMeters,
          this.unit,
          this.scaleFactor
        );
      }
    } else {
      this.el.totalSummary.classList.add('hidden');
    }
  }

  updateFrame(snapshot) {
    const last = this._lastHud;

    // 1. Live camera-to-target distance pill & tracking indicator (diff-only DOM writes)
    if (last.status !== snapshot.trackingStatus) {
      last.status = snapshot.trackingStatus;
      const dot = this.el.trackingDot;
      dot.classList.remove('status-locked', 'status-searching', 'status-lost');
      dot.classList.add(`status-${snapshot.trackingStatus}`);
    }

    const nextDistVal =
      snapshot.cameraToTargetMeters != null
        ? formatLength(snapshot.cameraToTargetMeters, this.unit, this.scaleFactor)
        : '--';

    if (last.distVal !== nextDistVal) {
      last.distVal = nextDistVal;
      this.el.liveDistanceValue.textContent = nextDistVal;
    }

    // 2. Contextual guidance pill
    let guidance = '';
    if (snapshot.trackingStatus !== 'locked') {
      guidance =
        snapshot.mode === 'wall'
          ? 'Aponte para o rodapé, quina ou batente da parede'
          : 'Mova o celular devagar apontando para uma superfície';
    } else if (snapshot.isSnappedToClose) {
      guidance = 'Toque em + para fechar a área';
    } else if (snapshot.mode === 'wall' && snapshot.pointCount === 0) {
      guidance = 'Fique de frente p/ a parede e toque em + no 1º ponto';
    } else if (snapshot.mode === 'wall' && snapshot.pointCount >= 1 && !snapshot.isClosed) {
      guidance = 'Parede travada · Meça largura, altura ou área e toque em +';
    } else if (snapshot.mode === 'vertical' && snapshot.pointCount >= 1 && !snapshot.isClosed) {
      guidance = 'Incline para cima/baixo no eixo vertical e toque em +';
    } else if (snapshot.mode === 'plane' && snapshot.pointCount >= 1 && !snapshot.isClosed) {
      guidance = 'Plano travado na altura do 1º ponto · Mire e toque em +';
    } else if (snapshot.isFallbackTarget) {
      guidance = 'Continuando no plano estimado · Mire e toque em +';
    } else if (snapshot.isClosed) {
      guidance = 'Área fechada · Toque em + para iniciar nova medição';
    } else if (snapshot.pointCount === 0) {
      guidance = 'Aponte para o ponto inicial e toque em +';
    }

    if (last.guidance !== guidance || last.guidanceSnap !== snapshot.isSnappedToClose) {
      last.guidance = guidance;
      last.guidanceSnap = snapshot.isSnappedToClose;
      if (guidance) {
        this.el.guidanceBanner.textContent = guidance;
        this.el.guidanceBanner.classList.remove('hidden');
        this.el.guidanceBanner.classList.toggle('is-snap', snapshot.isSnappedToClose);
      } else {
        this.el.guidanceBanner.classList.add('hidden');
      }
    }

    // 3. Shutter button state
    const isVertActive = snapshot.mode === 'vertical' && snapshot.pointCount >= 1 && !snapshot.isClosed;
    const isWallActive =
      (snapshot.mode === 'wall' || snapshot.isFallbackTarget) &&
      snapshot.pointCount >= 1 &&
      !snapshot.isClosed &&
      !snapshot.isSnappedToClose;
    if (last.canPlace !== snapshot.canPlacePoint) {
      last.canPlace = snapshot.canPlacePoint;
      this.el.btnAddPoint.disabled = !snapshot.canPlacePoint;
    }
    if (last.btnSnap !== snapshot.isSnappedToClose) {
      last.btnSnap = snapshot.isSnappedToClose;
      this.el.btnAddPoint.classList.toggle('is-snap', snapshot.isSnappedToClose);
    }
    if (last.btnVertical !== isVertActive) {
      last.btnVertical = isVertActive;
      this.el.btnAddPoint.classList.toggle('is-vertical', isVertActive);
    }
    if (last.btnWall !== isWallActive) {
      last.btnWall = isWallActive;
      this.el.btnAddPoint.classList.toggle('is-wall', isWallActive);
    }

    // 4. Project segment labels (DOM pooling for 60/120 Hz zero-GC performance)
    const activeIds = new Set();
    for (const seg of snapshot.segments) {
      activeIds.add(seg.id);
      let chip = this._segmentChipPool.get(seg.id);
      if (!chip) {
        chip = document.createElement('div');
        chip.className = 'measure-chip';
        chip.dataset.text = '';
        this.el.labelsLayer.appendChild(chip);
        this._segmentChipPool.set(seg.id, chip);
      }
      if (seg.visible) {
        const txt = formatLength(seg.distance, this.unit, this.scaleFactor);
        if (chip.dataset.text !== txt) {
          chip.dataset.text = txt;
          chip.textContent = txt;
        }
        chip.classList.toggle('is-closed', seg.isClosed);
        chip.style.transform = `translate3d(${Math.round(seg.x)}px, ${Math.round(seg.y)}px, 0) translate(-50%, -50%)`;
        chip.style.opacity = '1';
      } else {
        chip.style.opacity = '0';
      }
    }

    for (const [id, chip] of this._segmentChipPool.entries()) {
      if (!activeIds.has(id)) {
        chip.remove();
        this._segmentChipPool.delete(id);
      }
    }

    // 5. Live preview segment chip (hide 0.0 cm noise right after placing a point)
    if (
      snapshot.liveSegment &&
      snapshot.liveSegment.visible &&
      (snapshot.liveSegment.distance >= 0.005 || snapshot.liveSegment.snapped)
    ) {
      const ls = snapshot.liveSegment;
      const txt = formatLength(ls.distance, this.unit, this.scaleFactor);
      if (last.liveText !== txt) {
        last.liveText = txt;
        this.el.liveChip.textContent = txt;
      }
      const cls = ls.snapped ? 'snap' : ls.wall ? 'wall' : ls.vertical ? 'vert' : 'free';
      if (last.liveClass !== cls) {
        last.liveClass = cls;
        this.el.liveChip.classList.toggle('is-snap', ls.snapped);
        this.el.liveChip.classList.toggle('is-vertical', ls.vertical && !ls.snapped);
        this.el.liveChip.classList.toggle('is-wall', Boolean(ls.wall) && !ls.snapped);
      }
      this.el.liveChip.style.transform = `translate3d(${Math.round(ls.x)}px, ${Math.round(ls.y)}px, 0) translate(-50%, -50%)`;
      if (!last.liveVisible) {
        last.liveVisible = true;
        this.el.liveChip.style.opacity = '1';
      }
    } else if (last.liveVisible) {
      last.liveVisible = false;
      this.el.liveChip.style.opacity = '0';
    }

    // 6. Closed polygon area chip
    if (snapshot.areaLabel && snapshot.areaLabel.visible) {
      const al = snapshot.areaLabel;
      const txt = `Área ${formatArea(al.area, this.unit, this.scaleFactor)}`;
      if (last.areaText !== txt) {
        last.areaText = txt;
        this.el.areaChip.textContent = txt;
      }
      this.el.areaChip.style.transform = `translate3d(${Math.round(al.x)}px, ${Math.round(al.y)}px, 0) translate(-50%, -50%)`;
      if (!last.areaVisible) {
        last.areaVisible = true;
        this.el.areaChip.style.opacity = '1';
      }
    } else if (last.areaVisible) {
      last.areaVisible = false;
      this.el.areaChip.style.opacity = '0';
    }

    // 7. Throttled on-screen diagnostic HUD (~4 Hz, only when visible)
    if (
      snapshot.diag &&
      this.el.debugPanel &&
      !this.el.debugPanel.classList.contains('hidden')
    ) {
      const now = performance.now();
      if (now - last.lastDiagAt >= 250) {
        last.lastDiagAt = now;
        const d = snapshot.diag;
        this.el.debugPanel.textContent =
          `v1.4 | ${d.layer} | ${d.fps}fps (#${d.frames})\n` +
          `pose:${d.poseOk ? 'OK' : 'null'} hits:${d.hits} anc:${d.anchorsOk} m:${snapshot.mode}${snapshot.isFallbackTarget ? '(fb)' : ''}\n` +
          `ctx:${d.ctxLost ? 'LOST' : 'ok'}${d.lastErr ? ` err:${d.lastErr}` : ''}`;
      }
    }
  }

  _clearAllProjectedLabels() {
    for (const chip of this._segmentChipPool.values()) {
      chip.remove();
    }
    this._segmentChipPool.clear();
    this._lastHud.liveVisible = false;
    this._lastHud.areaVisible = false;
    this.el.liveChip.style.opacity = '0';
    this.el.areaChip.style.opacity = '0';
  }

  showToast(message) {
    if (!this.el.toast) return;
    this.el.toast.textContent = message;
    this.el.toast.classList.add('is-visible');
    clearTimeout(this._toastTimer);
    this._toastTimer = setTimeout(() => {
      this.el.toast.classList.remove('is-visible');
    }, 2200);
  }

  renderHistory(entries, { onCopy, onDelete }) {
    const container = this.el.historyList;
    if (!container) return;

    this.el.historyCount.textContent = String(entries.length);
    this.el.btnClearHistory.classList.toggle('hidden', entries.length === 0);

    if (entries.length === 0) {
      container.innerHTML =
        '<p class="history-empty">Nenhuma medição salva ainda. Durante uma medição, toque no ícone de salvar para guardar aqui.</p>';
      return;
    }

    container.innerHTML = '';
    for (const entry of entries) {
      const card = document.createElement('article');
      card.className = 'history-item';

      const dateStr = new Date(entry.createdAt).toLocaleString('pt-BR', {
        day: '2-digit',
        month: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
      });

      const primaryValue =
        entry.isClosed && entry.areaSqMeters != null
          ? formatArea(entry.areaSqMeters, this.unit, this.scaleFactor)
          : formatLength(entry.totalMeters, this.unit, this.scaleFactor);

      const segTexts = (entry.segmentsMeters || []).map((m) =>
        formatLength(m, this.unit, this.scaleFactor)
      );

      const subLine = entry.isClosed
        ? `Perímetro ${formatLength(entry.totalMeters, this.unit, this.scaleFactor)} · Lados: ${segTexts.join(' × ')}`
        : segTexts.length > 1
          ? `Trechos: ${segTexts.join(' + ')}`
          : entry.mode === 'vertical'
            ? 'Medição vertical'
            : 'Distância linear';

      card.innerHTML = `
        <div class="history-item-main">
          <div class="history-item-top">
            <span class="history-value">${primaryValue}</span>
            <span class="history-date">${dateStr}</span>
          </div>
          <p class="history-meta">${subLine}</p>
        </div>
        <div class="history-item-actions">
          <button type="button" class="icon-mini-btn" data-action="copy" aria-label="Copiar medição" title="Copiar">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>
          </button>
          <button type="button" class="icon-mini-btn danger" data-action="delete" aria-label="Excluir medição" title="Excluir">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 14H6L5 6"/></svg>
          </button>
        </div>
      `;

      const copyText = entry.isClosed
        ? `Área: ${primaryValue} (${subLine})`
        : `Medida: ${primaryValue}${segTexts.length > 1 ? ` (${subLine})` : ''}`;

      card.querySelector('[data-action="copy"]').addEventListener('click', () => onCopy(copyText));
      card.querySelector('[data-action="delete"]').addEventListener('click', () => onDelete(entry.id));

      container.appendChild(card);
    }
  }
}
