<div align="center">

# Teams Status Pilot

**Fluent-native Microsoft Teams Web presence manager for Violentmonkey**

Fixed statuses | Organic human simulation | Calendar & working hours | 1-click timed macros | Screen-share auto-cloak

<br />

[![Install Userscript with Violentmonkey](https://img.shields.io/badge/Install_Userscript-Violentmonkey-5B5FC7?style=for-the-badge&logo=tampermonkey&logoColor=white)](https://github.com/aabaw/teams-status-pilot/releases/latest/download/teams-status-pilot.user.js)
[![Get Violentmonkey](https://img.shields.io/badge/Get_Extension-Violentmonkey-292929?style=for-the-badge)](https://violentmonkey.github.io/get-it/)

[![Latest Release](https://img.shields.io/github/v/release/aabaw/teams-status-pilot?style=flat-square&label=Release&color=13a10e)](https://github.com/aabaw/teams-status-pilot/releases/latest)
[![CI Status](https://img.shields.io/github/actions/workflow/status/aabaw/teams-status-pilot/ci.yml?branch=main&style=flat-square&label=CI)](https://github.com/aabaw/teams-status-pilot/actions/workflows/ci.yml)
[![Teams Web v2](https://img.shields.io/badge/Teams_Web-v2_Fluent-5B5FC7?style=flat-square)](https://teams.cloud.microsoft)
[![TypeScript](https://img.shields.io/badge/Built_with-TypeScript_%2B_Vite-3178C6?style=flat-square)](./tsconfig.json)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue?style=flat-square)](./LICENSE)

<br />

<img src="./docs/assets/readme-showcase.jpg" alt="Teams Status Pilot - Fluent 2 Light and Dark Mode Showcase" width="100%" />

</div>

---

## 30-Second Quickstart

1. **Install Violentmonkey:** Add the [Violentmonkey browser extension](https://violentmonkey.github.io/get-it/) to Edge, Chrome, Brave, or Firefox.
2. **Install Teams Status Pilot:** Click the **[Install Userscript - Violentmonkey](https://github.com/aabaw/teams-status-pilot/releases/latest/download/teams-status-pilot.user.js)** button above and click **Confirm installation** (auto-updates are pre-configured).
3. **Open Teams Web:** Visit [`teams.cloud.microsoft`](https://teams.cloud.microsoft) - a compact **Status Pilot** pill docks in the bottom-right corner using your active Teams Light, Dark, or High Contrast theme.

> **Tip:** Right-click the docked pill for a 1-click quick menu, click outside the panel (or press **`Esc`**) to collapse it, drag the pill to snap it to any corner, or press **`Alt + Shift + P`** anytime to cloak or reveal the widget.

---

## Feature Highlights

### 1. Status & Human Simulation (`Status` Tab)

- **Master `Pilot Active` Switch + `Native` Daytime Mode:** Toggle the entire plugin on/off with one click, or run in **`Native`** daytime mode so Teams manages your normal workday activity while your **Lunch** and **Outside Working Hours** rules still run automatically.
- **Fixed Presence Lock & 5-Minute Idle Protection:** Hold `Available`, `Busy`, `Do not disturb`, `Be right back`, `Appear away`, or `Appear offline` (`OffWork`) using drift-aware presence sync (re-pushing only on transitions, wake/reconnect, observed external drift, or a slow hidden-tab fallback for `Available`), Web Locks, visibility overrides, and periodic page activity pulses, or click **Reset Status** to hand control back to Teams immediately.
- **Organic Human Simulation + Live 60-Minute Meter:** Set an hourly availability budget (`10%`-`95%`) and break range. A 60-segment rolling meter tracks your live `Available` vs `Away` ratio in real time.
  - **Smart Input Yield:** Typing or clicking inside Teams during a simulated `Away` break snaps you right back to `Available` (while clicks inside the Status Pilot widget itself are ignored).
  - **Call Awareness:** Automatically pauses simulated `Away` dips while you are in an active Teams call or meeting.
- **Quick Timed Overrides:** Pick any status, optional Teams status note, and duration (`15m`, `30m`, `45m`, `1h`, `2h`, or custom minutes). When the countdown finishes, your previous mode restores and the temporary note clears automatically.

### 2. 1-Click Custom Macros & Optional Hotkeys (`Macros` Tab)

- Includes ready-to-run starter presets (**Focus Block**, **Quick Break**, **Heads Down**, **Lunch Break**) plus a **Right-Click Quick Menu** directly on the docked pill.
- Create, edit, or delete macros combining **Status + Duration + Teams Status Note + Optional Keyboard Shortcut** (such as `Alt+Shift+1`), with a master toggle in `Settings` to enable or disable macro hotkeys.

### 3. Working Hours, Lunch, Off-Hours Notes & Calendar Yield (`Schedule` & `Settings`)

Choose between **`24/7 Active`**, **`Teams Sync`** (passively captures or syncs your working hours from Microsoft Teams / Graph), or **`Manual`** per-day hours, plus an optional **Automatic Lunch Break** with daily random jitter (`+/- min`) and auto-expiring lunch/off-hours status notes.

| Outside Working Hours Option        | Pill Badge            | Behavior                                                                              |
| :---------------------------------- | :-------------------- | :------------------------------------------------------------------------------------ |
| **Native Teams (idle)** _(Default)_ | `Dormant - Off-hours` | Releases any forced override once and lets native Teams go idle naturally.            |
| **Appear offline**                  | `Offline - Off-hours` | Actively holds `Appear offline` (`OffWork`) and pauses Smart Input Yield after hours. |
| **Appear away**                     | `Away - Off-hours`    | Actively holds `Appear away` until your next scheduled workday begins.                |

- **Calendar Free/Busy Auto-Yield (`Settings`):** Optionally yield `Fixed` and `Human Sim` to native Teams presence during scheduled busy (and optionally tentative) Outlook/Teams calendar meetings.
- **Laptop Sleep / Wake & Reconnect Recovery:** Detects wall-clock suspend gaps and network reconnects, automatically re-validating the cached presence token and re-syncing your active status and note.

### 4. Privacy, Backup, Activity Log & 24h Session Guard (`Settings` Tab)

- **Screen-Share Auto-Hide:** Hooks `navigator.mediaDevices.getDisplayMedia` to cloak the widget the instant you share a tab, window, or screen, restoring it once sharing stops.
- **Chat-Pinned Notes:** Optional toggle to pin active macro/timer status notes above coworkers' chat compose boxes when they message you.
- **JSON Backup / Restore & Presence Activity Mini-Log:** Export or import your settings, schedules, and macros as a `.json` file, and inspect the last 10 local status transitions in a collapsible activity list.
- **24h Session Timeout Recovery:** Detects Teams session-expired dialogs and remembered Microsoft Entra (`login.microsoftonline.com`) account tiles (skipping automatically if a password or MFA challenge is visible, with an hourly retry cap to prevent redirect loops).
- **Zero External Telemetry & Build Provenance:** Presence and Graph tokens stay strictly in local browser memory and only communicate directly with Microsoft's own `teams.cloud.microsoft` / `*.microsoft.com` endpoints. Published release bundles include signed GitHub Build Provenance Attestations verifiable with:

```powershell
gh attestation verify teams-status-pilot.user.js --repo aabaw/teams-status-pilot
```

---

<details>
<summary><strong>Developer & Maintainer Guide (Build, Tests & Automated Releases)</strong></summary>

<br />

### Local Development

Requires **Node.js 24+** and **pnpm 12+**.

```powershell
pnpm install        # Install dependencies and Lefthook Git hooks
pnpm run dev        # Start Vite + vite-plugin-monkey hot-reload server
pnpm run check      # Run Biome formatting and lint checks
pnpm run typecheck  # Run strict TypeScript compiler checks
pnpm run test       # Run Vitest unit and Shadow DOM integration tests
pnpm run build      # Build dist/teams-status-pilot.user.js and .meta.js
```

To test a local production build in Violentmonkey without pushing a release, drag `dist/teams-status-pilot.user.js` onto an open browser tab.

### Pull Request & Automated Release Workflow

`main` is protected by a GitHub Repository Ruleset requiring Pull Requests, squash merges, Conventional Commit PR titles, and passing CI checks.

1. Create a branch (`git switch -c feat/my-change` or `fix/my-fix`), commit using [Conventional Commits](https://www.conventionalcommits.org/), and open a Pull Request against `main`.
2. Squash-merge the PR once **`verify`** and **`pr-title`** pass:
   - `fix:` commits queue a **patch** bump (`1.0.0` -> `1.0.1`)
   - `feat:` commits queue a **minor** bump (`1.0.0` -> `1.1.0`)
   - `feat!:` / `BREAKING CHANGE:` commits queue a **major** bump (`1.0.0` -> `2.0.0`)
3. **Release Please** automatically opens or updates a `chore(main): release X.Y.Z` Pull Request updating `package.json`, `.release-please-manifest.json`, and `CHANGELOG.md`.
4. Merging that Release PR automatically tags `vX.Y.Z`, creates the GitHub Release, builds `teams-status-pilot.user.js` and `teams-status-pilot.meta.js`, signs SLSA build provenance attestations, and attaches both assets so Violentmonkey users receive the update automatically.

</details>

---

## License

Released under the [MIT License](./LICENSE).
