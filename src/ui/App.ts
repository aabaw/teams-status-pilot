import { fetchWorkHoursFromGraph } from '../api/workHoursSync';
import type { PilotEngine } from '../engine/stateMachine';
import { gmCopyText, gmRegisterMenu } from '../storage/gmBridge';
import { clearSessionDiagnostics, getSessionDiagnostics, type PilotStore } from '../storage/store';
import {
  type BaseMode,
  type CornerAnchor,
  type DayOfWeek,
  type OffHoursBehavior,
  type PilotState,
  type PilotTab,
  PRESENCE_META,
  PRESENCE_STATUSES,
  type PresenceStatus,
  type RuntimeTelemetry,
  type ScheduleSource,
  type StatusMacro,
} from '../types';
import {
  buildPillSummary,
  computeSnappedPillPosition,
  formatCountdown,
  formatSyncTimestamp,
  matchesShortcut,
  normalizeShortcutString,
  shouldMinimizeOnOutsidePointerDown,
} from './formatters';
import { createPresenceBadgeSvg, createUiIconSvg } from './icons';
import { PILOT_STYLES } from './styles';
import { attachTeamsThemeSync } from './themeObserver';

const HOST_ID = 'tsp-shadow-host';
const DAY_LABELS: readonly { day: DayOfWeek; short: string }[] = [
  { day: 1, short: 'Mon' },
  { day: 2, short: 'Tue' },
  { day: 3, short: 'Wed' },
  { day: 4, short: 'Thu' },
  { day: 5, short: 'Fri' },
  { day: 6, short: 'Sat' },
  { day: 0, short: 'Sun' },
];

export class PilotWidget {
  private readonly store: PilotStore;
  private readonly engine: PilotEngine;

  private hostEl: HTMLDivElement | null = null;
  private shadow: ShadowRoot | null = null;
  private anchorEl: HTMLDivElement | null = null;
  private pillBtn: HTMLButtonElement | null = null;
  private pillIconSlot: HTMLSpanElement | null = null;
  private pillPrimaryEl: HTMLSpanElement | null = null;
  private pillSecondaryEl: HTMLSpanElement | null = null;
  private pillTokenDot: HTMLSpanElement | null = null;
  private panelEl: HTMLDivElement | null = null;
  private headerIconSlot: HTMLSpanElement | null = null;
  private headerBadgeEl: HTMLSpanElement | null = null;
  private bannerEl: HTMLDivElement | null = null;
  private bodyEl: HTMLDivElement | null = null;
  private tabButtons = new Map<PilotTab, HTMLButtonElement>();

  private detachTheme: (() => void) | null = null;
  private detachShortcut: (() => void) | null = null;
  private detachOutsideDismiss: (() => void) | null = null;
  private unsubStore: (() => void) | null = null;
  private unsubTelemetry: (() => void) | null = null;
  private uiTickId: number | null = null;
  private lastStructureSignature = '';
  private quickOverrideStatus: PresenceStatus = 'Busy';
  private quickCustomMinutes = 30;
  private quickOverrideNote = '';
  private editingMacroId: string | null = null;
  private statusFeedback: string | null = null;

  constructor(store: PilotStore, engine: PilotEngine) {
    this.store = store;
    this.engine = engine;
  }

  mount(): void {
    this.registerExtensionMenus();
    this.installKeyboardShortcut();
    this.installOutsideDismiss();

    const tryAttach = (): void => {
      if (!document.body) {
        return;
      }
      if (!this.hostEl) {
        this.buildShadowTree();
      } else if (!this.hostEl.isConnected) {
        document.body.appendChild(this.hostEl);
      }
    };

    if (document.body) {
      tryAttach();
    } else {
      document.addEventListener('DOMContentLoaded', tryAttach, { once: true });
    }

    this.unsubStore = this.store.subscribe(() => {
      this.refreshAll(false);
    });
    this.unsubTelemetry = this.engine.subscribeTelemetry(() => {
      this.refreshLiveChrome();
    });

    this.uiTickId = window.setInterval(() => {
      tryAttach();
      this.refreshLiveChrome();
    }, 1000);
  }

  dispose(): void {
    if (this.uiTickId !== null) {
      window.clearInterval(this.uiTickId);
      this.uiTickId = null;
    }
    this.detachTheme?.();
    this.detachShortcut?.();
    this.detachOutsideDismiss?.();
    this.unsubStore?.();
    this.unsubTelemetry?.();
    this.hostEl?.remove();
  }

  private buildShadowTree(): void {
    const existing = document.getElementById(HOST_ID);
    existing?.remove();

    const host = document.createElement('div');
    host.id = HOST_ID;
    const shadow = host.attachShadow({ mode: 'open' });

    const styleEl = document.createElement('style');
    styleEl.textContent = PILOT_STYLES;
    shadow.appendChild(styleEl);

    const anchor = document.createElement('div');
    anchor.className = 'tsp-anchor';

    const panel = this.createPanelElement();
    const pill = this.createPillElement();

    anchor.appendChild(panel);
    anchor.appendChild(pill);
    shadow.appendChild(anchor);
    document.body.appendChild(host);

    this.hostEl = host;
    this.shadow = shadow;
    this.anchorEl = anchor;
    this.panelEl = panel;
    this.pillBtn = pill;

    this.detachTheme = attachTeamsThemeSync(host);
    this.refreshAll(true);
  }

  private createPillElement(): HTMLButtonElement {
    const pill = document.createElement('button');
    pill.type = 'button';
    pill.className = 'tsp-pill';
    pill.title = 'Teams Status Pilot - click to open, drag to move';

    const iconSlot = document.createElement('span');
    iconSlot.className = 'tsp-pill-icon';

    const primary = document.createElement('span');
    primary.className = 'tsp-pill-primary';

    const sep = document.createElement('span');
    sep.className = 'tsp-pill-sep';

    const secondary = document.createElement('span');
    secondary.className = 'tsp-pill-secondary';

    const tokenDot = document.createElement('span');
    tokenDot.className = 'tsp-token-warn';
    tokenDot.title = 'Waiting for Teams presence token';

    pill.append(iconSlot, primary, sep, secondary, tokenDot);

    this.pillIconSlot = iconSlot;
    this.pillPrimaryEl = primary;
    this.pillSecondaryEl = secondary;
    this.pillTokenDot = tokenDot;

    this.attachPillDragAndClick(pill);
    return pill;
  }

  private attachPillDragAndClick(pill: HTMLButtonElement): void {
    let dragging = false;
    let moved = false;
    let startX = 0;
    let startY = 0;
    let initialLeft = 0;
    let initialTop = 0;

    pill.addEventListener('pointerdown', (ev: PointerEvent) => {
      if (ev.button !== 0 || !this.anchorEl) {
        return;
      }
      dragging = true;
      moved = false;
      startX = ev.clientX;
      startY = ev.clientY;
      const rect = this.anchorEl.getBoundingClientRect();
      initialLeft = rect.left;
      initialTop = rect.top;
      pill.setPointerCapture(ev.pointerId);
    });

    pill.addEventListener('pointermove', (ev: PointerEvent) => {
      if (!dragging || !this.anchorEl) {
        return;
      }
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      if (!moved && Math.hypot(dx, dy) < 6) {
        return;
      }
      moved = true;

      this.anchorEl.style.top = `${Math.max(8, initialTop + dy)}px`;
      this.anchorEl.style.left = `${Math.max(8, initialLeft + dx)}px`;
      this.anchorEl.style.right = 'auto';
      this.anchorEl.style.bottom = 'auto';
    });

    const finishPointer = (ev: PointerEvent): void => {
      if (!dragging) {
        return;
      }
      dragging = false;
      if (pill.hasPointerCapture(ev.pointerId)) {
        pill.releasePointerCapture(ev.pointerId);
      }

      if (moved && this.anchorEl) {
        const rect = this.anchorEl.getBoundingClientRect();
        const snapped = computeSnappedPillPosition({
          rectLeft: rect.left,
          rectTop: rect.top,
          rectWidth: rect.width,
          rectHeight: rect.height,
          viewportWidth: window.innerWidth,
          viewportHeight: window.innerHeight,
        });
        this.store.updateUi({ pillPosition: snapped });
        this.applyAnchorPosition(snapped.corner, snapped.offsetX, snapped.offsetY);
        return;
      }

      const current = this.store.getState();
      this.store.updateUi({ minimized: !current.ui.minimized });
    };

    pill.addEventListener('pointerup', finishPointer);
    pill.addEventListener('pointercancel', finishPointer);
  }

  private createPanelElement(): HTMLDivElement {
    const panel = document.createElement('div');
    panel.className = 'tsp-panel';

    const header = document.createElement('div');
    header.className = 'tsp-header';

    const titleWrap = document.createElement('div');
    titleWrap.className = 'tsp-header-title';

    const iconSlot = document.createElement('span');
    iconSlot.className = 'tsp-pill-icon';

    const titleText = document.createElement('span');
    titleText.className = 'tsp-title-text';
    titleText.textContent = 'Status Pilot';

    const badge = document.createElement('span');
    badge.className = 'tsp-subtitle-badge';

    titleWrap.append(iconSlot, titleText, badge);

    const actions = document.createElement('div');
    actions.className = 'tsp-header-actions';

    const cloakBtn = document.createElement('button');
    cloakBtn.type = 'button';
    cloakBtn.className = 'tsp-icon-btn';
    cloakBtn.title = 'Hide widget (restore via shortcut or Violentmonkey menu)';
    cloakBtn.appendChild(createUiIconSvg('eyeOff'));
    cloakBtn.addEventListener('click', () => {
      this.store.updateUi({ hidden: true, minimized: true });
    });

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'tsp-icon-btn';
    closeBtn.title = 'Minimize panel';
    closeBtn.appendChild(createUiIconSvg('close'));
    closeBtn.addEventListener('click', () => {
      this.minimizePanel();
    });

    actions.append(cloakBtn, closeBtn);
    header.append(titleWrap, actions);

    const tabsBar = document.createElement('div');
    tabsBar.className = 'tsp-tabs';
    const tabs: readonly { id: PilotTab; label: string }[] = [
      { id: 'status', label: 'Status' },
      { id: 'macros', label: 'Macros' },
      { id: 'schedule', label: 'Schedule' },
      { id: 'settings', label: 'Settings' },
    ];

    this.tabButtons.clear();
    for (const tab of tabs) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'tsp-tab';
      btn.textContent = tab.label;
      btn.addEventListener('click', () => {
        this.editingMacroId = null;
        this.statusFeedback = null;
        this.store.updateUi({ activeTab: tab.id });
      });
      this.tabButtons.set(tab.id, btn);
      tabsBar.appendChild(btn);
    }

    const banner = document.createElement('div');
    banner.className = 'tsp-banner';
    banner.hidden = true;

    const body = document.createElement('div');
    body.className = 'tsp-body';

    panel.append(header, tabsBar, banner, body);

    this.headerIconSlot = iconSlot;
    this.headerBadgeEl = badge;
    this.bannerEl = banner;
    this.bodyEl = body;

    return panel;
  }

  private applyAnchorPosition(corner: CornerAnchor, offsetX: number, offsetY: number): void {
    if (!this.anchorEl) {
      return;
    }
    this.anchorEl.dataset.corner = corner;
    this.anchorEl.style.top = corner.startsWith('top') ? `${offsetY}px` : 'auto';
    this.anchorEl.style.bottom = corner.startsWith('bottom') ? `${offsetY}px` : 'auto';
    this.anchorEl.style.left = corner.endsWith('left') ? `${offsetX}px` : 'auto';
    this.anchorEl.style.right = corner.endsWith('right') ? `${offsetX}px` : 'auto';
  }

  private computeStructureSignature(state: PilotState): string {
    const macroSig = state.macros
      .map((m) => `${m.id}:${m.label}:${m.status}:${m.durationMinutes}:${m.note}`)
      .join('|');
    const daySig = DAY_LABELS.map(({ day }) => {
      const d = state.schedule.manualDays[day];
      return `${day}:${d.enabled ? 1 : 0}:${d.startTime}-${d.endTime}`;
    }).join(',');
    const sim = state.simulation;
    const simSig = [
      sim.availablePercent,
      sim.minBreakMinutes,
      sim.maxBreakMinutes,
      sim.smartInputYield ? 1 : 0,
      sim.pauseDuringCalls ? 1 : 0,
    ].join(':');
    const lunch = state.schedule.lunch;
    const lunchSig = [
      lunch.enabled ? 1 : 0,
      lunch.startTime,
      lunch.endTime,
      lunch.status,
      lunch.jitterMinutes,
    ].join(':');

    return [
      state.ui.minimized ? 'min' : 'open',
      state.ui.activeTab,
      state.ui.pillPosition.corner,
      state.ui.autoHideOnScreenShare ? 1 : 0,
      state.ui.pinNotesWhenMessaged ? 1 : 0,
      state.ui.toggleShortcut,
      state.ui.heartbeatSeconds,
      state.pilotEnabled ? 'on' : 'off',
      state.mode,
      state.fixedStatus,
      state.fixedNote,
      simSig,
      state.timedOverride.active ? state.timedOverride.startedAt : 0,
      state.schedule.source,
      state.schedule.offHoursBehavior,
      state.schedule.synced.lastSyncedAt ?? 0,
      lunchSig,
      daySig,
      macroSig,
      state.sessionGuard.autoRecoverSession ? 1 : 0,
      state.sessionGuard.captureDiagnostics ? 1 : 0,
      state.sessionGuard.preferredAccountHint,
      this.editingMacroId ?? '',
      this.statusFeedback ?? '',
    ].join('::');
  }

  private refreshAll(forceBody: boolean): void {
    if (!this.hostEl || !this.panelEl || !this.bodyEl) {
      return;
    }

    const state = this.store.getState();
    const { corner, offsetX, offsetY } = state.ui.pillPosition;
    this.applyAnchorPosition(corner, offsetX, offsetY);

    this.panelEl.hidden = state.ui.minimized;
    this.pillBtn?.setAttribute('aria-expanded', String(!state.ui.minimized));
    for (const [tabId, btn] of this.tabButtons.entries()) {
      btn.dataset.active = String(tabId === state.ui.activeTab);
    }

    this.refreshLiveChrome();

    const nextSig = this.computeStructureSignature(state);
    const activeFocusedInBody =
      this.shadow?.activeElement !== null &&
      this.shadow?.activeElement !== undefined &&
      this.bodyEl.contains(this.shadow.activeElement);

    if (!forceBody && nextSig === this.lastStructureSignature && activeFocusedInBody) {
      return;
    }
    if (forceBody || nextSig !== this.lastStructureSignature) {
      this.lastStructureSignature = nextSig;
      this.renderActiveTabBody(state);
    }
  }

  private refreshLiveChrome(): void {
    if (!this.hostEl) {
      return;
    }
    const state = this.store.getState();
    const telemetry = this.engine.getTelemetry();
    const now = Date.now();

    const shouldCloak =
      state.ui.hidden || (state.ui.autoHideOnScreenShare && telemetry.screenSharing);
    this.hostEl.classList.toggle('tsp-cloaked', shouldCloak);

    const summary = buildPillSummary(state, telemetry, now);

    if (this.pillIconSlot) {
      this.pillIconSlot.replaceChildren(createPresenceBadgeSvg(summary.badgeStatus, 14));
    }
    if (this.pillPrimaryEl) {
      this.pillPrimaryEl.textContent = summary.primary;
    }
    if (this.pillSecondaryEl) {
      this.pillSecondaryEl.textContent = summary.secondary;
    }
    if (this.pillTokenDot) {
      const needsToken =
        state.pilotEnabled &&
        (state.mode !== 'off' ||
          state.schedule.source !== 'disabled' ||
          state.schedule.lunch.enabled);
      this.pillTokenDot.hidden = telemetry.tokenCaptured || !needsToken;
    }

    if (this.headerIconSlot) {
      this.headerIconSlot.replaceChildren(createPresenceBadgeSvg(summary.badgeStatus, 14));
    }
    if (this.headerBadgeEl) {
      this.headerBadgeEl.textContent = `${summary.primary} - ${summary.secondary}`;
    }

    this.updateLiveBanner(state, telemetry, now);
  }

  private updateLiveBanner(state: PilotState, telemetry: RuntimeTelemetry, now: number): void {
    if (!this.bannerEl) {
      return;
    }

    if (!state.pilotEnabled) {
      this.bannerEl.hidden = false;
      this.bannerEl.textContent = 'Pilot is off - Teams manages presence natively.';
      return;
    }

    if (state.mode === 'timed' && state.timedOverride.active) {
      const rem = Math.max(0, state.timedOverride.expiresAt - now);
      const label = PRESENCE_META[state.timedOverride.status].label;
      this.bannerEl.hidden = false;
      this.bannerEl.replaceChildren();

      const text = document.createElement('span');
      text.textContent = `Timed ${label}: ${formatCountdown(rem)} left`;

      const cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'tsp-chip';
      cancelBtn.textContent = 'Restore';
      cancelBtn.addEventListener('click', () => {
        this.store.clearTimedOverride();
      });

      this.bannerEl.append(text, cancelBtn);
      return;
    }

    const needsToken =
      state.mode !== 'off' || state.schedule.source !== 'disabled' || state.schedule.lunch.enabled;
    if (needsToken && !telemetry.tokenCaptured) {
      this.bannerEl.hidden = false;
      this.bannerEl.textContent =
        'Waiting for Teams presence token - click any chat or tab in Teams once.';
      return;
    }

    if (telemetry.lastError) {
      this.bannerEl.hidden = false;
      this.bannerEl.textContent = telemetry.lastError;
      return;
    }

    if (state.pilotEnabled && telemetry.scheduleDormant) {
      this.bannerEl.hidden = false;
      if (state.schedule.offHoursBehavior === 'offline') {
        this.bannerEl.textContent = 'Outside working hours - holding Appear offline.';
      } else if (state.schedule.offHoursBehavior === 'away') {
        this.bannerEl.textContent = 'Outside working hours - holding Appear away.';
      } else {
        this.bannerEl.textContent = 'Outside working hours - released to native Teams.';
      }
      return;
    }

    if (
      state.mode === 'simulation' &&
      telemetry.nextTransitionAt !== null &&
      telemetry.nextTransitionAt > now
    ) {
      const rem = telemetry.nextTransitionAt - now;
      const nextLabel = telemetry.effectiveStatus === 'Available' ? 'Away' : 'Available';
      this.bannerEl.hidden = false;
      this.bannerEl.textContent = `Next simulated shift to ${nextLabel} in ${formatCountdown(rem)}`;
      return;
    }

    this.bannerEl.hidden = true;
  }

  private renderActiveTabBody(state: PilotState): void {
    if (!this.bodyEl) {
      return;
    }
    this.bodyEl.replaceChildren();

    if (state.ui.activeTab === 'status') {
      this.renderStatusTab(this.bodyEl, state);
      return;
    }
    if (state.ui.activeTab === 'macros') {
      this.renderMacrosTab(this.bodyEl, state);
      return;
    }
    if (state.ui.activeTab === 'schedule') {
      this.renderScheduleTab(this.bodyEl, state);
      return;
    }
    this.renderSettingsTab(this.bodyEl, state);
  }

  private renderStatusTab(container: HTMLElement, state: PilotState): void {
    const modeSection = document.createElement('div');
    modeSection.className = 'tsp-section';

    const masterCard = document.createElement('div');
    masterCard.className = 'tsp-card';
    const pilotRow = this.createCheckboxRow(
      'Pilot Active',
      'Master switch for status control and schedule rules',
      state.pilotEnabled,
      (checked) => this.store.setPilotEnabled(checked),
    );
    masterCard.appendChild(pilotRow);
    container.appendChild(masterCard);

    const modeLabel = document.createElement('div');
    modeLabel.className = 'tsp-label';
    modeLabel.textContent = 'Daytime Presence Mode';

    const seg = document.createElement('div');
    seg.className = 'tsp-segmented';
    const baseMode: BaseMode = state.mode === 'timed' ? state.timedOverride.returnMode : state.mode;
    const modes: readonly { id: BaseMode; label: string }[] = [
      { id: 'off', label: 'Native' },
      { id: 'fixed', label: 'Fixed' },
      { id: 'simulation', label: 'Human Sim' },
    ];

    for (const item of modes) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'tsp-seg-btn';
      btn.dataset.active = String(
        state.pilotEnabled && state.mode !== 'timed' && baseMode === item.id,
      );
      btn.textContent = item.label;
      btn.addEventListener('click', () => {
        this.store.setMode(item.id);
      });
      seg.appendChild(btn);
    }

    modeSection.append(modeLabel, seg);
    container.appendChild(modeSection);

    if (baseMode === 'fixed' || state.mode === 'off') {
      const fixedSec = document.createElement('div');
      fixedSec.className = 'tsp-section';
      const lbl = document.createElement('div');
      lbl.className = 'tsp-label';
      lbl.textContent = 'Fixed Presence Status';

      const grid = document.createElement('div');
      grid.className = 'tsp-status-grid';
      for (const st of PRESENCE_STATUSES) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'tsp-status-btn';
        btn.dataset.selected = String(
          state.pilotEnabled && state.mode === 'fixed' && state.fixedStatus === st,
        );
        btn.append(createPresenceBadgeSvg(st, 14));
        const txt = document.createElement('span');
        txt.textContent = PRESENCE_META[st].label;
        btn.appendChild(txt);
        btn.addEventListener('click', () => {
          this.store.setFixedStatus(st, true);
        });
        grid.appendChild(btn);
      }

      fixedSec.append(lbl, grid);
      if (state.mode === 'off') {
        const resetRow = document.createElement('div');
        resetRow.className = 'tsp-row';
        const resetHint = document.createElement('span');
        resetHint.className = 'tsp-row-hint';
        resetHint.textContent = 'Clear any manual override held by Teams';
        const resetStatusBtn = document.createElement('button');
        resetStatusBtn.type = 'button';
        resetStatusBtn.className = 'tsp-chip';
        resetStatusBtn.textContent = 'Reset Status';
        resetStatusBtn.addEventListener('click', () => {
          void this.engine.resetNativePresenceNow();
        });
        resetRow.append(resetHint, resetStatusBtn);
        fixedSec.appendChild(resetRow);
      }
      container.appendChild(fixedSec);
    }

    if (baseMode === 'simulation') {
      container.appendChild(this.buildSimulationCard(state));
    }

    container.appendChild(this.buildQuickTimedCard());
  }

  private buildSimulationCard(state: PilotState): HTMLElement {
    const card = document.createElement('div');
    card.className = 'tsp-card';

    const pct = state.simulation.availablePercent;
    const availMins = Math.round((pct / 100) * 60);
    const awayMins = 60 - availMins;

    const sliderLabel = document.createElement('div');
    sliderLabel.className = 'tsp-label';
    const leftSpan = document.createElement('span');
    leftSpan.textContent = 'Hourly Availability Budget';
    const rightSpan = document.createElement('span');
    rightSpan.textContent = `${pct}% (~${availMins}m Avail / ${awayMins}m Away)`;
    sliderLabel.append(leftSpan, rightSpan);

    const slider = document.createElement('input');
    slider.type = 'range';
    slider.className = 'tsp-slider';
    slider.min = '10';
    slider.max = '95';
    slider.step = '5';
    slider.value = String(pct);
    slider.addEventListener('input', () => {
      const val = Number.parseInt(slider.value, 10);
      const av = Math.round((val / 100) * 60);
      rightSpan.textContent = `${val}% (~${av}m Avail / ${60 - av}m Away)`;
    });
    slider.addEventListener('change', () => {
      this.store.updateSimulation({ availablePercent: Number.parseInt(slider.value, 10) });
    });

    const breakRow = document.createElement('div');
    breakRow.className = 'tsp-row';
    const breakLbl = document.createElement('span');
    breakLbl.className = 'tsp-row-title';
    breakLbl.textContent = 'Away break range (min)';

    const rangeInputs = document.createElement('div');
    rangeInputs.className = 'tsp-row';

    const minInput = document.createElement('input');
    minInput.type = 'number';
    minInput.className = 'tsp-input';
    minInput.style.width = '56px';
    minInput.min = '1';
    minInput.max = '30';
    minInput.value = String(state.simulation.minBreakMinutes);

    const dash = document.createElement('span');
    dash.textContent = '-';

    const maxInput = document.createElement('input');
    maxInput.type = 'number';
    maxInput.className = 'tsp-input';
    maxInput.style.width = '56px';
    maxInput.min = '1';
    maxInput.max = '45';
    maxInput.value = String(state.simulation.maxBreakMinutes);

    const saveRange = (): void => {
      this.store.updateSimulation({
        minBreakMinutes: Number.parseInt(minInput.value, 10) || 3,
        maxBreakMinutes: Number.parseInt(maxInput.value, 10) || 12,
      });
    };
    minInput.addEventListener('change', saveRange);
    maxInput.addEventListener('change', saveRange);

    rangeInputs.append(minInput, dash, maxInput);
    breakRow.append(breakLbl, rangeInputs);

    const yieldCheck = this.createCheckboxRow(
      'Smart Input Yield',
      'Snap back to Available when typing or clicking in Teams',
      state.simulation.smartInputYield,
      (checked) => this.store.updateSimulation({ smartInputYield: checked }),
    );

    const callCheck = this.createCheckboxRow(
      'Pause during real calls',
      'Hold simulation dips while in an active call',
      state.simulation.pauseDuringCalls,
      (checked) => this.store.updateSimulation({ pauseDuringCalls: checked }),
    );

    card.append(sliderLabel, slider, breakRow, yieldCheck, callCheck);
    return card;
  }

  private buildQuickTimedCard(): HTMLElement {
    const card = document.createElement('div');
    card.className = 'tsp-card';

    const lbl = document.createElement('div');
    lbl.className = 'tsp-label';
    lbl.textContent = 'Quick Timed Override';

    const topRow = document.createElement('div');
    topRow.className = 'tsp-row';

    const statusSelect = document.createElement('select');
    statusSelect.className = 'tsp-select';
    statusSelect.style.flex = '1';
    for (const st of PRESENCE_STATUSES) {
      const opt = document.createElement('option');
      opt.value = st;
      opt.textContent = PRESENCE_META[st].label;
      opt.selected = st === this.quickOverrideStatus;
      statusSelect.appendChild(opt);
    }
    statusSelect.addEventListener('change', () => {
      this.quickOverrideStatus = statusSelect.value as PresenceStatus;
    });

    topRow.appendChild(statusSelect);

    const noteInput = document.createElement('input');
    noteInput.type = 'text';
    noteInput.className = 'tsp-input';
    noteInput.placeholder = 'Optional Teams status note (auto-clears)';
    noteInput.value = this.quickOverrideNote;
    noteInput.addEventListener('input', () => {
      this.quickOverrideNote = noteInput.value;
    });

    const chips = document.createElement('div');
    chips.className = 'tsp-chips';
    for (const mins of [15, 30, 45, 60, 120]) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'tsp-chip';
      chip.textContent = mins >= 60 ? `${mins / 60}h` : `${mins}m`;
      chip.addEventListener('click', () => {
        this.store.startTimedOverride({
          status: this.quickOverrideStatus,
          durationMinutes: mins,
          note: this.quickOverrideNote,
        });
      });
      chips.appendChild(chip);
    }

    const customRow = document.createElement('div');
    customRow.className = 'tsp-row';
    const minField = document.createElement('input');
    minField.type = 'number';
    minField.className = 'tsp-input';
    minField.style.width = '76px';
    minField.min = '1';
    minField.max = '720';
    minField.value = String(this.quickCustomMinutes);
    minField.addEventListener('input', () => {
      this.quickCustomMinutes = Number.parseInt(minField.value, 10) || 30;
    });

    const minUnit = document.createElement('span');
    minUnit.className = 'tsp-row-hint';
    minUnit.textContent = 'minutes';

    const startBtn = document.createElement('button');
    startBtn.type = 'button';
    startBtn.className = 'tsp-btn tsp-btn-brand';
    startBtn.style.marginLeft = 'auto';
    startBtn.textContent = 'Start Timer';
    startBtn.addEventListener('click', () => {
      this.store.startTimedOverride({
        status: this.quickOverrideStatus,
        durationMinutes: Math.max(1, Number.parseInt(minField.value, 10) || 30),
        note: this.quickOverrideNote,
      });
    });

    customRow.append(minField, minUnit, startBtn);
    card.append(lbl, topRow, noteInput, chips, customRow);
    return card;
  }

  private renderMacrosTab(container: HTMLElement, state: PilotState): void {
    const headerRow = document.createElement('div');
    headerRow.className = 'tsp-row';
    const lbl = document.createElement('span');
    lbl.className = 'tsp-label';
    lbl.textContent = '1-Click Status Macros';

    const newBtn = document.createElement('button');
    newBtn.type = 'button';
    newBtn.className = 'tsp-btn';
    newBtn.textContent = this.editingMacroId === '__new__' ? 'Cancel' : '+ New Macro';
    newBtn.addEventListener('click', () => {
      this.editingMacroId = this.editingMacroId === '__new__' ? null : '__new__';
      this.refreshAll(true);
    });

    headerRow.append(lbl, newBtn);
    container.appendChild(headerRow);

    if (this.editingMacroId !== null) {
      const existing = state.macros.find((m) => m.id === this.editingMacroId) ?? null;
      container.appendChild(this.buildMacroEditor(existing));
    }

    for (const macro of state.macros) {
      const card = document.createElement('div');
      card.className = 'tsp-card';

      const row = document.createElement('div');
      row.className = 'tsp-row';

      const left = document.createElement('div');
      left.className = 'tsp-row';
      left.appendChild(createPresenceBadgeSvg(macro.status, 14));

      const textCol = document.createElement('div');
      textCol.className = 'tsp-row-text';
      const title = document.createElement('span');
      title.className = 'tsp-row-title';
      title.textContent = macro.label;
      const sub = document.createElement('span');
      sub.className = 'tsp-row-hint';
      const durText = macro.durationMinutes > 0 ? `${macro.durationMinutes}m` : 'Indefinite';
      sub.textContent = `${PRESENCE_META[macro.status].shortLabel} - ${durText}${
        macro.note ? ` - "${macro.note}"` : ''
      }`;
      textCol.append(title, sub);
      left.appendChild(textCol);

      const actions = document.createElement('div');
      actions.className = 'tsp-row';

      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'tsp-chip';
      editBtn.textContent = 'Edit';
      editBtn.addEventListener('click', () => {
        this.editingMacroId = macro.id;
        this.refreshAll(true);
      });

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'tsp-icon-btn';
      delBtn.title = 'Delete macro';
      delBtn.appendChild(createUiIconSvg('trash'));
      delBtn.addEventListener('click', () => {
        this.store.deleteMacro(macro.id);
      });

      const runBtn = document.createElement('button');
      runBtn.type = 'button';
      runBtn.className = 'tsp-btn tsp-btn-brand';
      runBtn.appendChild(createUiIconSvg('play', 12));
      const runTxt = document.createElement('span');
      runTxt.textContent = 'Run';
      runBtn.appendChild(runTxt);
      runBtn.addEventListener('click', () => {
        if (macro.durationMinutes > 0) {
          this.store.startTimedOverride({
            status: macro.status,
            durationMinutes: macro.durationMinutes,
            note: macro.note,
            macroId: macro.id,
          });
          return;
        }
        this.store.setFixedStatus(macro.status, true, macro.note);
      });

      actions.append(editBtn, delBtn, runBtn);
      row.append(left, actions);
      card.appendChild(row);
      container.appendChild(card);
    }
  }

  private buildMacroEditor(existing: StatusMacro | null): HTMLElement {
    const card = document.createElement('div');
    card.className = 'tsp-card';

    const nameInput = document.createElement('input');
    nameInput.type = 'text';
    nameInput.className = 'tsp-input';
    nameInput.placeholder = 'Macro name (e.g. Deep Focus)';
    nameInput.value = existing?.label ?? '';

    const midRow = document.createElement('div');
    midRow.className = 'tsp-row';

    const statusSelect = document.createElement('select');
    statusSelect.className = 'tsp-select';
    statusSelect.style.flex = '1';
    for (const st of PRESENCE_STATUSES) {
      const opt = document.createElement('option');
      opt.value = st;
      opt.textContent = PRESENCE_META[st].label;
      opt.selected = st === (existing?.status ?? 'DoNotDisturb');
      statusSelect.appendChild(opt);
    }

    const durInput = document.createElement('input');
    durInput.type = 'number';
    durInput.className = 'tsp-input';
    durInput.style.width = '78px';
    durInput.min = '0';
    durInput.max = '720';
    durInput.title = 'Duration in minutes (0 = indefinite Fixed status)';
    durInput.value = String(existing?.durationMinutes ?? 30);

    midRow.append(statusSelect, durInput);

    const noteInput = document.createElement('input');
    noteInput.type = 'text';
    noteInput.className = 'tsp-input';
    noteInput.placeholder = 'Optional Teams status note';
    noteInput.value = existing?.note ?? '';

    const saveRow = document.createElement('div');
    saveRow.className = 'tsp-row';
    const hint = document.createElement('span');
    hint.className = 'tsp-row-hint';
    hint.textContent = '0 min = indefinite';

    const saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.className = 'tsp-btn tsp-btn-brand';
    saveBtn.textContent = 'Save Macro';
    saveBtn.addEventListener('click', () => {
      const label = nameInput.value.trim() || 'Custom Macro';
      const id = existing?.id ?? `macro-${Date.now()}`;
      this.store.upsertMacro({
        id,
        label,
        status: statusSelect.value as PresenceStatus,
        durationMinutes: Math.max(0, Number.parseInt(durInput.value, 10) || 0),
        note: noteInput.value.trim(),
      });
      this.editingMacroId = null;
      this.refreshAll(true);
    });

    saveRow.append(hint, saveBtn);
    card.append(nameInput, midRow, noteInput, saveRow);
    return card;
  }

  private renderScheduleTab(container: HTMLElement, state: PilotState): void {
    const srcSection = document.createElement('div');
    srcSection.className = 'tsp-section';
    const lbl = document.createElement('div');
    lbl.className = 'tsp-label';
    lbl.textContent = 'Working Hours Guardrail';

    const seg = document.createElement('div');
    seg.className = 'tsp-segmented';
    const sources: readonly { id: ScheduleSource; label: string }[] = [
      { id: 'disabled', label: '24/7 Active' },
      { id: 'teams-sync', label: 'Teams Sync' },
      { id: 'manual', label: 'Manual' },
    ];
    for (const s of sources) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'tsp-seg-btn';
      btn.dataset.active = String(state.schedule.source === s.id);
      btn.textContent = s.label;
      btn.addEventListener('click', () => {
        this.store.updateSchedule({ source: s.id });
      });
      seg.appendChild(btn);
    }
    srcSection.append(lbl, seg);
    container.appendChild(srcSection);

    if (state.schedule.source !== 'disabled') {
      const offCard = document.createElement('div');
      offCard.className = 'tsp-card';

      const offRow = document.createElement('div');
      offRow.className = 'tsp-row';

      const offText = document.createElement('div');
      offText.className = 'tsp-row-text';
      const offTitle = document.createElement('span');
      offTitle.className = 'tsp-row-title';
      offTitle.textContent = 'Outside Working Hours';
      const offHint = document.createElement('span');
      offHint.className = 'tsp-row-hint';
      offHint.textContent = 'Action when outside active schedule';
      offText.append(offTitle, offHint);

      const offSelect = document.createElement('select');
      offSelect.className = 'tsp-select';
      const behaviors: readonly { id: OffHoursBehavior; label: string }[] = [
        { id: 'native', label: 'Native Teams (idle)' },
        { id: 'offline', label: 'Appear offline' },
        { id: 'away', label: 'Appear away' },
      ];
      for (const b of behaviors) {
        const opt = document.createElement('option');
        opt.value = b.id;
        opt.textContent = b.label;
        opt.selected = state.schedule.offHoursBehavior === b.id;
        offSelect.appendChild(opt);
      }
      offSelect.addEventListener('change', () => {
        this.store.updateSchedule({
          offHoursBehavior: offSelect.value as OffHoursBehavior,
        });
      });

      offRow.append(offText, offSelect);
      offCard.appendChild(offRow);
      container.appendChild(offCard);
    }

    if (state.schedule.source === 'teams-sync') {
      const syncCard = document.createElement('div');
      syncCard.className = 'tsp-card';

      const top = document.createElement('div');
      top.className = 'tsp-row';
      const info = document.createElement('div');
      info.className = 'tsp-row-text';
      const t1 = document.createElement('span');
      t1.className = 'tsp-row-title';
      t1.textContent = formatSyncTimestamp(state.schedule.synced.lastSyncedAt);
      const t2 = document.createElement('span');
      t2.className = 'tsp-row-hint';
      t2.textContent =
        this.statusFeedback ??
        (state.schedule.synced.timeZone
          ? `Time zone: ${state.schedule.synced.timeZone}`
          : 'Open Teams Calendar once to capture work hours automatically.');
      info.append(t1, t2);

      const syncBtn = document.createElement('button');
      syncBtn.type = 'button';
      syncBtn.className = 'tsp-btn';
      syncBtn.appendChild(createUiIconSvg('sync', 13));
      const syncTxt = document.createElement('span');
      syncTxt.textContent = 'Sync';
      syncBtn.appendChild(syncTxt);
      syncBtn.addEventListener('click', () => {
        this.statusFeedback = 'Syncing from Microsoft Graph...';
        this.refreshAll(true);
        void fetchWorkHoursFromGraph().then((res) => {
          if (res.synced) {
            this.statusFeedback = 'Synced Teams working hours.';
            this.store.saveSyncedWorkHours(res.synced);
            return;
          }
          this.statusFeedback = res.error;
          this.refreshAll(true);
        });
      });

      top.append(info, syncBtn);
      syncCard.appendChild(top);

      for (const { day, short } of DAY_LABELS) {
        const d = state.schedule.synced.days[day];
        const row = document.createElement('div');
        row.className = 'tsp-row';
        const dName = document.createElement('span');
        dName.className = 'tsp-row-title';
        dName.textContent = short;
        const dVal = document.createElement('span');
        dVal.className = 'tsp-row-hint';
        dVal.textContent = d.enabled ? `${d.startTime} - ${d.endTime}` : 'Off';
        row.append(dName, dVal);
        syncCard.appendChild(row);
      }

      container.appendChild(syncCard);
    }

    if (state.schedule.source === 'manual') {
      const manualCard = document.createElement('div');
      manualCard.className = 'tsp-card';

      for (const { day, short } of DAY_LABELS) {
        const currentDay = state.schedule.manualDays[day];
        const row = document.createElement('div');
        row.className = 'tsp-day-row';

        const checkLbl = document.createElement('label');
        checkLbl.className = 'tsp-check-label';
        const chk = document.createElement('input');
        chk.type = 'checkbox';
        chk.className = 'tsp-check';
        chk.checked = currentDay.enabled;
        const span = document.createElement('span');
        span.textContent = short;
        checkLbl.append(chk, span);

        const startIn = document.createElement('input');
        startIn.type = 'time';
        startIn.className = 'tsp-input';
        startIn.value = currentDay.startTime;
        startIn.disabled = !currentDay.enabled;

        const sep = document.createElement('span');
        sep.textContent = '-';

        const endIn = document.createElement('input');
        endIn.type = 'time';
        endIn.className = 'tsp-input';
        endIn.value = currentDay.endTime;
        endIn.disabled = !currentDay.enabled;

        const updateDay = (): void => {
          const latest = this.store.getState().schedule.manualDays;
          this.store.updateSchedule({
            manualDays: {
              ...latest,
              [day]: {
                enabled: chk.checked,
                startTime: startIn.value || '09:00',
                endTime: endIn.value || '18:00',
              },
            },
          });
        };

        chk.addEventListener('change', updateDay);
        startIn.addEventListener('change', updateDay);
        endIn.addEventListener('change', updateDay);

        row.append(checkLbl, startIn, sep, endIn);
        manualCard.appendChild(row);
      }
      container.appendChild(manualCard);
    }

    container.appendChild(this.buildLunchCard(state));
  }

  private buildLunchCard(state: PilotState): HTMLElement {
    const lunch = state.schedule.lunch;
    const card = document.createElement('div');
    card.className = 'tsp-card';

    const toggle = this.createCheckboxRow(
      'Automatic Lunch Break',
      'Shift to Away / BRB during daily lunch window',
      lunch.enabled,
      (checked) =>
        this.store.updateSchedule({
          lunch: { ...this.store.getState().schedule.lunch, enabled: checked },
        }),
    );
    card.appendChild(toggle);

    if (lunch.enabled) {
      const timeRow = document.createElement('div');
      timeRow.className = 'tsp-row';

      const startIn = document.createElement('input');
      startIn.type = 'time';
      startIn.className = 'tsp-input';
      startIn.value = lunch.startTime;

      const dash = document.createElement('span');
      dash.textContent = '-';

      const endIn = document.createElement('input');
      endIn.type = 'time';
      endIn.className = 'tsp-input';
      endIn.value = lunch.endTime;

      const statusSel = document.createElement('select');
      statusSel.className = 'tsp-select';
      for (const st of ['Away', 'BeRightBack'] as const) {
        const opt = document.createElement('option');
        opt.value = st;
        opt.textContent = PRESENCE_META[st].shortLabel;
        opt.selected = lunch.status === st;
        statusSel.appendChild(opt);
      }

      const jitterRow = document.createElement('div');
      jitterRow.className = 'tsp-row';
      const jText = document.createElement('span');
      jText.className = 'tsp-row-hint';
      jText.textContent = 'Random daily jitter (+/- min)';
      const jInput = document.createElement('input');
      jInput.type = 'number';
      jInput.className = 'tsp-input';
      jInput.style.width = '64px';
      jInput.min = '0';
      jInput.max = '30';
      jInput.value = String(lunch.jitterMinutes);

      const saveLunch = (): void => {
        this.store.updateSchedule({
          lunch: {
            enabled: true,
            startTime: startIn.value || '12:30',
            endTime: endIn.value || '13:30',
            status: statusSel.value as 'Away' | 'BeRightBack',
            jitterMinutes: Number.parseInt(jInput.value, 10) || 0,
          },
        });
      };

      startIn.addEventListener('change', saveLunch);
      endIn.addEventListener('change', saveLunch);
      statusSel.addEventListener('change', saveLunch);
      jInput.addEventListener('change', saveLunch);

      timeRow.append(startIn, dash, endIn, statusSel);
      jitterRow.append(jText, jInput);
      card.append(timeRow, jitterRow);
    }

    return card;
  }

  private renderSettingsTab(container: HTMLElement, state: PilotState): void {
    const cloakCard = document.createElement('div');
    cloakCard.className = 'tsp-card';

    const autoHideRow = this.createCheckboxRow(
      'Auto-hide on screen share',
      'Cloak widget immediately while sharing tab, window, or screen',
      state.ui.autoHideOnScreenShare,
      (checked) => this.store.updateUi({ autoHideOnScreenShare: checked }),
    );

    const hotkeyRow = document.createElement('div');
    hotkeyRow.className = 'tsp-row';
    const hkLbl = document.createElement('span');
    hkLbl.className = 'tsp-row-title';
    hkLbl.textContent = 'Cloak shortcut';
    const hkInput = document.createElement('input');
    hkInput.type = 'text';
    hkInput.dataset.role = 'shortcut-input';
    hkInput.className = 'tsp-input';
    hkInput.style.width = '128px';
    hkInput.value = state.ui.toggleShortcut;
    hkInput.addEventListener('change', () => {
      const clean = normalizeShortcutString(hkInput.value);
      hkInput.value = clean;
      this.store.updateUi({ toggleShortcut: clean });
    });
    hotkeyRow.append(hkLbl, hkInput);

    const cornerRow = document.createElement('div');
    cornerRow.className = 'tsp-row';
    const cLbl = document.createElement('span');
    cLbl.className = 'tsp-row-title';
    cLbl.textContent = 'Docked corner';
    const cSelect = document.createElement('select');
    cSelect.className = 'tsp-select';
    const corners: readonly { id: CornerAnchor; label: string }[] = [
      { id: 'bottom-right', label: 'Bottom right' },
      { id: 'bottom-left', label: 'Bottom left' },
      { id: 'top-right', label: 'Top right' },
      { id: 'top-left', label: 'Top left' },
    ];
    for (const c of corners) {
      const opt = document.createElement('option');
      opt.value = c.id;
      opt.textContent = c.label;
      opt.selected = state.ui.pillPosition.corner === c.id;
      cSelect.appendChild(opt);
    }
    cSelect.addEventListener('change', () => {
      this.store.updateUi({
        pillPosition: {
          ...this.store.getState().ui.pillPosition,
          corner: cSelect.value as CornerAnchor,
        },
      });
    });
    cornerRow.append(cLbl, cSelect);

    const pinNotesRow = this.createCheckboxRow(
      'Pin status notes in chats',
      'Show active macro/timer notes when coworkers message you',
      state.ui.pinNotesWhenMessaged,
      (checked) => this.store.updateUi({ pinNotesWhenMessaged: checked }),
    );

    cloakCard.append(autoHideRow, pinNotesRow, hotkeyRow, cornerRow);
    container.appendChild(cloakCard);

    const sessionCard = document.createElement('div');
    sessionCard.className = 'tsp-card';

    const recoverRow = this.createCheckboxRow(
      'Auto re-sign-in on 24h timeout',
      'Click session-expired prompts and remembered Entra tile automatically',
      state.sessionGuard.autoRecoverSession,
      (checked) => this.store.updateSessionGuard({ autoRecoverSession: checked }),
    );

    const hintInput = document.createElement('input');
    hintInput.type = 'text';
    hintInput.className = 'tsp-input';
    hintInput.placeholder = 'Optional Entra account email hint (if multi-account)';
    hintInput.value = state.sessionGuard.preferredAccountHint;
    hintInput.addEventListener('change', () => {
      this.store.updateSessionGuard({ preferredAccountHint: hintInput.value.trim() });
    });

    const diagCheck = this.createCheckboxRow(
      'Capture timeout diagnostics',
      'Save sanitized modal snapshots to refine timeout recovery',
      state.sessionGuard.captureDiagnostics,
      (checked) => this.store.updateSessionGuard({ captureDiagnostics: checked }),
    );

    const logs = getSessionDiagnostics();
    const diagActions = document.createElement('div');
    diagActions.className = 'tsp-row';
    const diagCount = document.createElement('span');
    diagCount.className = 'tsp-row-hint';
    diagCount.textContent = this.statusFeedback ?? `${logs.length} diagnostic event(s) stored`;

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'tsp-btn';
    copyBtn.appendChild(createUiIconSvg('copy', 12));
    const copyTxt = document.createElement('span');
    copyTxt.textContent = 'Copy Logs';
    copyBtn.appendChild(copyTxt);
    copyBtn.addEventListener('click', () => {
      this.copyDiagnosticsToClipboard();
    });

    const clearBtn = document.createElement('button');
    clearBtn.type = 'button';
    clearBtn.className = 'tsp-chip';
    clearBtn.textContent = 'Clear';
    clearBtn.addEventListener('click', () => {
      clearSessionDiagnostics();
      this.statusFeedback = 'Diagnostics cleared.';
      this.refreshAll(true);
    });

    diagActions.append(diagCount, copyBtn, clearBtn);
    sessionCard.append(recoverRow, hintInput, diagCheck, diagActions);
    container.appendChild(sessionCard);

    const footerRow = document.createElement('div');
    footerRow.className = 'tsp-row';
    const hbLbl = document.createElement('span');
    hbLbl.className = 'tsp-row-hint';
    hbLbl.textContent = 'Heartbeat (sec)';
    const hbIn = document.createElement('input');
    hbIn.type = 'number';
    hbIn.className = 'tsp-input';
    hbIn.style.width = '64px';
    hbIn.min = '20';
    hbIn.max = '180';
    hbIn.value = String(state.ui.heartbeatSeconds);
    hbIn.addEventListener('change', () => {
      this.store.updateUi({ heartbeatSeconds: Number.parseInt(hbIn.value, 10) || 45 });
    });

    const resetBtn = document.createElement('button');
    resetBtn.type = 'button';
    resetBtn.className = 'tsp-chip';
    resetBtn.style.marginLeft = 'auto';
    resetBtn.textContent = 'Reset Defaults';
    resetBtn.addEventListener('click', () => {
      this.store.resetToDefaults();
    });

    footerRow.append(hbLbl, hbIn, resetBtn);
    container.appendChild(footerRow);
  }

  private createCheckboxRow(
    title: string,
    hint: string,
    checked: boolean,
    onChange: (next: boolean) => void,
  ): HTMLElement {
    const row = document.createElement('label');
    row.className = 'tsp-row';
    row.style.cursor = 'pointer';

    const textWrap = document.createElement('div');
    textWrap.className = 'tsp-row-text';
    const t = document.createElement('span');
    t.className = 'tsp-row-title';
    t.textContent = title;
    const h = document.createElement('span');
    h.className = 'tsp-row-hint';
    h.textContent = hint;
    textWrap.append(t, h);

    const input = document.createElement('input');
    input.type = 'checkbox';
    input.className = 'tsp-check';
    input.checked = checked;
    input.addEventListener('change', () => {
      onChange(input.checked);
    });

    row.append(textWrap, input);
    return row;
  }

  private copyDiagnosticsToClipboard(): void {
    const payload = JSON.stringify(getSessionDiagnostics(), null, 2);
    const copiedViaGm = gmCopyText(payload);
    if (copiedViaGm) {
      this.statusFeedback = 'Copied diagnostics JSON to clipboard.';
      this.refreshAll(true);
      return;
    }
    if (typeof navigator.clipboard?.writeText === 'function') {
      void navigator.clipboard.writeText(payload).then(() => {
        this.statusFeedback = 'Copied diagnostics JSON to clipboard.';
        this.refreshAll(true);
      });
      return;
    }
    this.statusFeedback = 'Clipboard API unavailable.';
    this.refreshAll(true);
  }

  private minimizePanel(): void {
    const current = this.store.getState().ui;
    if (current.minimized) {
      return;
    }
    this.statusFeedback = null;
    this.editingMacroId = null;
    this.store.updateUi({ minimized: true });
  }

  private installKeyboardShortcut(): void {
    this.detachShortcut?.();
    const onKeyDown = (event: KeyboardEvent): void => {
      const activeInShadow = this.shadow?.activeElement as HTMLElement | null | undefined;
      if (activeInShadow?.dataset?.role === 'shortcut-input') {
        if (event.key === 'Escape') {
          activeInShadow.blur();
          event.preventDefault();
          event.stopPropagation();
        }
        return;
      }
      const current = this.store.getState().ui;
      if (
        event.key === 'Escape' &&
        !event.altKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.shiftKey
      ) {
        if (!current.minimized && !current.hidden) {
          if (activeInShadow) {
            event.preventDefault();
            event.stopPropagation();
          }
          this.minimizePanel();
        }
        return;
      }
      if (!matchesShortcut(event, current.toggleShortcut)) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      this.store.updateUi({ hidden: !current.hidden });
    };
    window.addEventListener('keydown', onKeyDown, true);
    this.detachShortcut = () => {
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }

  private installOutsideDismiss(): void {
    this.detachOutsideDismiss?.();
    const onPointerDown = (event: PointerEvent): void => {
      const ui = this.store.getState().ui;
      const shouldMinimize = shouldMinimizeOnOutsidePointerDown({
        event,
        hostElement: this.hostEl,
        hostId: HOST_ID,
        minimized: ui.minimized,
        hidden: ui.hidden,
      });
      if (shouldMinimize) {
        this.minimizePanel();
      }
    };

    const onWindowBlur = (): void => {
      const ui = this.store.getState().ui;
      if (ui.minimized || ui.hidden) {
        return;
      }
      const activeEl = document.activeElement;
      if (activeEl instanceof HTMLIFrameElement) {
        const rect = activeEl.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
          this.minimizePanel();
        }
      }
    };

    window.addEventListener('pointerdown', onPointerDown, { passive: true, capture: true });
    window.addEventListener('blur', onWindowBlur);
    this.detachOutsideDismiss = () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('blur', onWindowBlur);
    };
  }

  private registerExtensionMenus(): void {
    gmRegisterMenu('Show / Hide Status Pilot Widget', () => {
      const ui = this.store.getState().ui;
      this.store.updateUi({ hidden: !ui.hidden, minimized: false });
    });
    gmRegisterMenu('Mode: Human Simulation', () => {
      this.store.setMode('simulation');
    });
    gmRegisterMenu('Mode: Fixed Available', () => {
      this.store.setFixedStatus('Available', true);
    });
    gmRegisterMenu('Mode: Native Daytime (Keep Schedule Active)', () => {
      this.store.setMode('off');
    });
    gmRegisterMenu('Toggle Master Pilot On / Off', () => {
      this.store.setPilotEnabled(!this.store.getState().pilotEnabled);
    });
    gmRegisterMenu('Copy Session Diagnostics JSON', () => {
      this.copyDiagnosticsToClipboard();
    });
  }
}
