export const PILOT_STYLES = `
:host {
  all: initial;
  --tsp-font: 'Segoe UI Variable', 'Segoe UI', -apple-system, BlinkMacSystemFont, sans-serif;
  --tsp-radius-lg: 10px;
  --tsp-radius-md: 6px;
  --tsp-radius-pill: 999px;
  font-family: var(--tsp-font);
  color: var(--tsp-fg-1, #242424);
  color-scheme: light;
  z-index: 2147483000;
  position: fixed;
  pointer-events: none;
}

:host([data-theme="dark"]),
:host([data-theme="high-contrast"]) {
  color-scheme: dark;
}

:host(.tsp-cloaked) {
  display: none !important;
}

* {
  box-sizing: border-box;
  font-family: inherit;
}

.tsp-anchor {
  position: fixed;
  display: flex;
  flex-direction: column;
  gap: 8px;
  pointer-events: none;
  z-index: 2147483000;
}

.tsp-anchor[data-corner="bottom-right"] {
  align-items: flex-end;
}

.tsp-anchor[data-corner="bottom-left"] {
  align-items: flex-start;
}

.tsp-anchor[data-corner="top-right"] {
  align-items: flex-end;
  flex-direction: column-reverse;
}

.tsp-anchor[data-corner="top-left"] {
  align-items: flex-start;
  flex-direction: column-reverse;
}

.tsp-pill {
  pointer-events: auto;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  height: 34px;
  padding: 0 12px 0 10px;
  border-radius: var(--tsp-radius-pill);
  background: var(--tsp-bg-1, #ffffff);
  color: var(--tsp-fg-1, #242424);
  border: 1px solid var(--tsp-stroke-1, #d1d1d1);
  box-shadow: var(--tsp-shadow);
  cursor: pointer;
  user-select: none;
  touch-action: none;
  transition: background 120ms ease, border-color 120ms ease, transform 120ms ease;
}

.tsp-pill:hover {
  background: var(--tsp-bg-hover, #f0f0f0);
}

.tsp-pill:focus-visible {
  outline: 2px solid var(--tsp-brand, #5b5fc7);
  outline-offset: 2px;
}

.tsp-pill-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.tsp-pill-primary {
  font-size: 12.5px;
  font-weight: 600;
  line-height: 1;
  white-space: nowrap;
}

.tsp-pill-sep {
  width: 3px;
  height: 3px;
  border-radius: 50%;
  background: var(--tsp-fg-3, #707070);
}

.tsp-pill-secondary {
  font-size: 12px;
  color: var(--tsp-fg-2, #616161);
  line-height: 1;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.tsp-token-warn {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #eaa300;
  flex-shrink: 0;
}

.tsp-panel {
  pointer-events: auto;
  width: 368px;
  max-width: calc(100vw - 24px);
  max-height: min(780px, calc(100vh - 72px));
  display: flex;
  flex-direction: column;
  background: var(--tsp-bg-1, #ffffff);
  color: var(--tsp-fg-1, #242424);
  border: 1px solid var(--tsp-stroke-1, #d1d1d1);
  border-radius: var(--tsp-radius-lg);
  box-shadow: var(--tsp-shadow);
  overflow: hidden;
}

.tsp-panel[hidden] {
  display: none !important;
}

.tsp-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 12px;
  background: var(--tsp-bg-2, #fafafa);
  border-bottom: 1px solid var(--tsp-stroke-2, #e0e0e0);
}

.tsp-header-title {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.tsp-title-text {
  font-size: 13px;
  font-weight: 600;
  white-space: nowrap;
}

.tsp-subtitle-badge {
  font-size: 11px;
  padding: 2px 7px;
  border-radius: var(--tsp-radius-pill);
  background: var(--tsp-bg-3, #f5f5f5);
  color: var(--tsp-fg-2, #616161);
  border: 1px solid var(--tsp-stroke-2, #e0e0e0);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.tsp-header-actions {
  display: flex;
  align-items: center;
  gap: 4px;
}

.tsp-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  border: none;
  border-radius: var(--tsp-radius-md);
  background: transparent;
  color: var(--tsp-fg-2, #616161);
  cursor: pointer;
}

.tsp-icon-btn:hover {
  background: var(--tsp-bg-hover, #f0f0f0);
  color: var(--tsp-fg-1, #242424);
}

.tsp-tabs {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  padding: 0 8px;
  background: var(--tsp-bg-2, #fafafa);
  border-bottom: 1px solid var(--tsp-stroke-2, #e0e0e0);
}

.tsp-tab {
  position: relative;
  padding: 8px 4px;
  border: none;
  background: transparent;
  color: var(--tsp-fg-2, #616161);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  text-align: center;
}

.tsp-tab:hover {
  color: var(--tsp-fg-1, #242424);
}

.tsp-tab[data-active="true"] {
  color: var(--tsp-fg-1, #242424);
  font-weight: 600;
}

.tsp-tab[data-active="true"]::after {
  content: '';
  position: absolute;
  left: 10px;
  right: 10px;
  bottom: 0;
  height: 2.5px;
  border-radius: 2px 2px 0 0;
  background: var(--tsp-brand, #5b5fc7);
}

.tsp-banner {
  padding: 7px 12px;
  font-size: 11.5px;
  background: var(--tsp-bg-3, #f5f5f5);
  color: var(--tsp-fg-2, #616161);
  border-bottom: 1px solid var(--tsp-stroke-2, #e0e0e0);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.tsp-banner[hidden] {
  display: none !important;
}

.tsp-body {
  padding: 10px 12px;
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-width: thin;
  scrollbar-color: var(--tsp-stroke-1, #616161) transparent;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.tsp-body::-webkit-scrollbar {
  width: 6px;
}

.tsp-body::-webkit-scrollbar-track {
  background: transparent;
}

.tsp-body::-webkit-scrollbar-thumb {
  background: var(--tsp-stroke-1, #616161);
  border-radius: 999px;
}

.tsp-section {
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.tsp-label {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--tsp-fg-2, #616161);
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.tsp-segmented {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 4px;
  padding: 3px;
  border-radius: var(--tsp-radius-md);
  background: var(--tsp-bg-3, #f5f5f5);
  border: 1px solid var(--tsp-stroke-2, #e0e0e0);
}

.tsp-seg-btn {
  padding: 5px 6px;
  font-size: 12px;
  font-weight: 500;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: var(--tsp-fg-2, #616161);
  cursor: pointer;
}

.tsp-seg-btn[data-active="true"] {
  background: var(--tsp-brand, #5b5fc7);
  color: var(--tsp-brand-fg, #ffffff);
  font-weight: 600;
}

.tsp-status-grid {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 6px;
}

.tsp-status-btn {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 7px 9px;
  border-radius: var(--tsp-radius-md);
  border: 1px solid var(--tsp-stroke-2, #e0e0e0);
  background: var(--tsp-bg-2, #fafafa);
  color: var(--tsp-fg-1, #242424);
  font-size: 12px;
  cursor: pointer;
  text-align: left;
}

.tsp-status-btn:hover {
  background: var(--tsp-bg-hover, #f0f0f0);
}

.tsp-status-btn[data-selected="true"] {
  border-color: var(--tsp-brand, #5b5fc7);
  box-shadow: inset 0 0 0 1px var(--tsp-brand, #5b5fc7);
  font-weight: 600;
}

.tsp-card {
  padding: 9px 10px;
  border-radius: var(--tsp-radius-md);
  background: var(--tsp-bg-2, #fafafa);
  border: 1px solid var(--tsp-stroke-2, #e0e0e0);
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.tsp-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.tsp-row-text {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.tsp-row-title {
  font-size: 12px;
  font-weight: 500;
  color: var(--tsp-fg-1, #242424);
}

.tsp-row-hint {
  font-size: 11px;
  color: var(--tsp-fg-3, #707070);
}

.tsp-input,
.tsp-select {
  height: 28px;
  padding: 0 8px;
  border-radius: 4px;
  border: 1px solid var(--tsp-stroke-1, #d1d1d1);
  background: var(--tsp-bg-1, #ffffff);
  color: var(--tsp-fg-1, #242424);
  font-size: 12px;
}

.tsp-input:focus,
.tsp-select:focus {
  outline: 2px solid var(--tsp-brand, #5b5fc7);
  outline-offset: -1px;
}

.tsp-slider {
  width: 100%;
  accent-color: var(--tsp-brand, #5b5fc7);
  cursor: pointer;
}

.tsp-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}

.tsp-chip,
.tsp-btn {
  height: 28px;
  padding: 0 10px;
  border-radius: 4px;
  border: 1px solid var(--tsp-stroke-1, #d1d1d1);
  background: var(--tsp-bg-1, #ffffff);
  color: var(--tsp-fg-1, #242424);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
}

.tsp-chip:hover,
.tsp-btn:hover {
  background: var(--tsp-bg-hover, #f0f0f0);
}

.tsp-btn-brand {
  background: var(--tsp-brand, #5b5fc7);
  border-color: var(--tsp-brand, #5b5fc7);
  color: var(--tsp-brand-fg, #ffffff);
}

.tsp-btn-brand:hover {
  background: var(--tsp-brand-hover, #4f52b2);
}

.tsp-day-row {
  display: grid;
  grid-template-columns: 58px 1fr auto 1fr;
  align-items: center;
  gap: 6px;
  font-size: 12px;
}

.tsp-day-row .tsp-input {
  height: 26px;
}

.tsp-check-label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  cursor: pointer;
}

.tsp-check {
  accent-color: var(--tsp-brand, #5b5fc7);
  width: 14px;
  height: 14px;
  cursor: pointer;
}

.tsp-quick-menu {
  pointer-events: auto;
  position: fixed;
  min-width: 204px;
  padding: 5px;
  border-radius: var(--tsp-radius-md);
  background: var(--tsp-bg-1, #ffffff);
  color: var(--tsp-fg-1, #242424);
  border: 1px solid var(--tsp-stroke-1, #d1d1d1);
  box-shadow: var(--tsp-shadow);
  z-index: 2147483050;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.tsp-quick-menu[hidden] {
  display: none !important;
}

.tsp-menu-item {
  width: 100%;
  border: none;
  background: transparent;
  color: var(--tsp-fg-1, #242424);
  font-size: 12px;
  padding: 6px 8px;
  border-radius: 4px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  cursor: pointer;
  text-align: left;
}

.tsp-menu-item:hover {
  background: var(--tsp-bg-hover, #f0f0f0);
}

.tsp-menu-item:focus-visible,
.tsp-tab:focus-visible,
.tsp-seg-btn:focus-visible,
.tsp-status-btn:focus-visible {
  outline: 2px solid var(--tsp-brand, #5b5fc7);
  outline-offset: -1px;
}

.tsp-menu-sep {
  height: 1px;
  margin: 3px 4px;
  background: var(--tsp-stroke-2, #e0e0e0);
}

.tsp-kbd {
  font-size: 10.5px;
  padding: 1px 5px;
  border-radius: 4px;
  border: 1px solid var(--tsp-stroke-1, #d1d1d1);
  background: var(--tsp-bg-3, #f5f5f5);
  color: var(--tsp-fg-2, #616161);
  font-family: var(--tsp-font);
  white-space: nowrap;
}

.tsp-meter-bar {
  display: grid;
  grid-template-columns: repeat(60, minmax(0, 1fr));
  gap: 1px;
  height: 10px;
  border-radius: 3px;
  overflow: hidden;
  background: var(--tsp-bg-3, #f5f5f5);
  padding: 1px;
  border: 1px solid var(--tsp-stroke-2, #e0e0e0);
}

.tsp-meter-seg[data-state="Available"] {
  background: #13a10e;
}

.tsp-meter-seg[data-state="Away"] {
  background: #eaa300;
}

.tsp-meter-seg[data-state="untracked"] {
  background: transparent;
}

.tsp-log-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-height: 150px;
  overflow-y: auto;
}

.tsp-log-item {
  font-size: 11px;
  color: var(--tsp-fg-2, #616161);
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
}

.tsp-log-time {
  font-variant-numeric: tabular-nums;
  color: var(--tsp-fg-3, #707070);
  flex-shrink: 0;
}
`;
