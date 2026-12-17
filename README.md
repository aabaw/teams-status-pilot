# Teams Status Pilot

Fluent-native Microsoft Teams Web presence manager for **Violentmonkey** - featuring fixed statuses,
organic availability simulation, synced working hours, 24h session timeout recovery, and 1-click
timed macros.

## Features

- **Fixed Presence Mode:** Lock any native status (`Available`, `Busy`, `Do not disturb`,
  `Be right back`, `Appear away`, `Appear offline`) with periodic Web Worker heartbeats.
- **Human Simulation Mode:** Adjust a target hourly availability budget (`10%`-`95%`) and break
  duration range with a rolling 60-minute balance tracker, **Smart Input Yield** (snaps back to
  `Available` when you type or click in Teams), and automatic pause during real calls.
- **Timed Overrides & Custom Macros:** Start quick countdown timers (`15m`, `30m`, `45m`, `1h`,
  `2h`, or custom minutes) or create 1-click macros combining status, duration, and optional
  auto-expiring Teams status notes.
- **Working Hours & Lunch Guardrail:** Run 24/7, sync work hours from Microsoft Teams / Graph, or
  configure a custom per-day schedule with an optional lunch break window and deterministic daily
  jitter. Outside working hours, choose between releasing to native Teams, forcing `Appear offline`, or forcing `Appear away`.
- **Fluent 2 Shadow-DOM UI & Auto-Hide:** Styled inside an open Shadow DOM root that tracks Teams
  Light, Dark, and High Contrast themes. Includes corner-snapping drag, auto-hide during screen
  sharing (`getDisplayMedia`), a configurable cloak hotkey (`Alt+Shift+P`), and Violentmonkey toolbar
  menu actions.
- **24h Session Timeout Guard & Diagnostics:** Detects Teams session prompts and Entra
  `login.microsoftonline.com` account tiles (with hourly loop protection and skip guards when
  passwords or MFA prompts are shown), while recording redacted diagnostic snapshots you can copy
  from **Settings -> Copy Logs** or the Violentmonkey menu.

## Installation in Violentmonkey

### Option A: Install Latest Release (Auto-Updating)

1. Install the **Violentmonkey** browser extension.
2. Open the latest release asset URL:
   `https://github.com/aabaw/teams-status-pilot/releases/latest/download/teams-status-pilot.user.js`
3. Violentmonkey opens the install prompt with `@updateURL` and `@downloadURL` wired for future
   releases.

### Option B: Build Locally from Source

```powershell
pnpm install
pnpm run build
```

Drag `dist/teams-status-pilot.user.js` into an open tab in your browser to install it into
Violentmonkey, or run `pnpm run dev` for hot-reload development via `vite-plugin-monkey`.

## Development & Quality Checks

```powershell
pnpm run check      # Biome lint and formatting check
pnpm run typecheck  # Strict TypeScript check
pnpm run test       # Vitest unit tests
pnpm run build      # Typecheck + production userscript bundle
```

Commits follow [Conventional Commits](https://www.conventionalcommits.org/) (`feat:`, `fix:`,
`chore:`, `ci:`, `docs:`, `test:`) and are validated locally by Lefthook and Commitlint.

## Releasing a New Version

1. Bump the version in `package.json` (or update and push an annotated Git tag such as `v0.1.0`):

```powershell
git tag -a v0.1.0 -m "Release v0.1.0"
git push origin v0.1.0
```

2. The `Release Userscript` GitHub Actions workflow runs checks and tests, builds
   `teams-status-pilot.user.js` and `teams-status-pilot.meta.js`, and attaches both files to the
   GitHub Release.

## License

[MIT](./LICENSE)
