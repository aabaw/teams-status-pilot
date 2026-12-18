# Changelog

All notable changes to **Teams Status Pilot** are documented in this file.

## [1.0.0](https://github.com/aabaw/teams-status-pilot/compare/v0.2.2...v1.0.0) (2026-12-18)


### Features

* **engine:** add calendar auto-yield, wake recovery, scheduled notes, and backup store ([#14](https://github.com/aabaw/teams-status-pilot/issues/14)) ([ef75ed4](https://github.com/aabaw/teams-status-pilot/commit/ef75ed4943698f035c74b280111889b2d1a98de5))
* **release:** add build provenance attestations and v1.0.0 documentation ([#17](https://github.com/aabaw/teams-status-pilot/issues/17)) ([ad65d8a](https://github.com/aabaw/teams-status-pilot/commit/ad65d8a9e5d9266a293b670259f0b3b2785952bc))
* **ui:** add pill quick menu, 60m sim meter, macro shortcuts, backup UI, and DOM tests ([#16](https://github.com/aabaw/teams-status-pilot/issues/16)) ([8fc05aa](https://github.com/aabaw/teams-status-pilot/commit/8fc05aa2670d5d5c779c99b1dd0aca4cab8718c2))

## [0.2.2](https://github.com/aabaw/teams-status-pilot/compare/v0.2.1...v0.2.2) (2026-12-18)


### Bug Fixes

* **ui:** collapse open panel on outside click and Escape key ([#12](https://github.com/aabaw/teams-status-pilot/issues/12)) ([01de3cc](https://github.com/aabaw/teams-status-pilot/commit/01de3cc4e5cb3ac8598da3065fc6891fac62de32))

## [0.2.1](https://github.com/aabaw/teams-status-pilot/compare/v0.2.0...v0.2.1) (2026-12-18)


### Bug Fixes

* **engine:** prevent idle away flip, remove blob worker csp, and expand panel height ([#10](https://github.com/aabaw/teams-status-pilot/issues/10)) ([527c867](https://github.com/aabaw/teams-status-pilot/commit/527c867b9253ba90631548ab6922cb7516faf464))

## [0.2.0](https://github.com/aabaw/teams-status-pilot/compare/v0.1.0...v0.2.0) (2026-12-18)


### Features

* **engine:** add master pilot toggle and native schedule off-hours reset ([#7](https://github.com/aabaw/teams-status-pilot/issues/7)) ([18f08ec](https://github.com/aabaw/teams-status-pilot/commit/18f08ec59da141a77cc880b13632face8f3f7db7))

## [0.1.0](https://github.com/aabaw/teams-status-pilot/releases/tag/v0.1.0) (2026-12-17)

### Features

- **Fixed Presence Mode:** Lock `Available`, `Busy`, `Do not disturb`, `Be right back`, `Appear away`, or `Appear offline` (`OffWork` activity payload) with unthrottled background heartbeats and manual override release (`Reset Status`).
- **Human Simulation Mode:** Target an hourly availability budget (`10%`-`95%`) over a rolling 60-minute window with randomized break durations, **Smart Input Yield**, and automatic pause during active Teams calls.
- **Timed Overrides & 1-Click Macros:** Launch quick countdown overrides or saved status macros with optional auto-expiring and chat-pinned Teams status notes.
- **Working Hours, Lunch & Off-Hours Dormancy:** Run `24/7 Active`, sync working hours from Microsoft Teams / Graph, or define a manual weekday schedule with daily jittered lunch windows and configurable off-hours behavior (`Native Teams`, `Appear offline`, or `Appear away`).
- **Fluent 2 Shadow-DOM Widget & Auto-Cloak:** Match Teams Light, Dark, and High Contrast themes inside an isolated Shadow DOM with corner-snapping drag, automatic hiding on screen share (`getDisplayMedia`), `Alt+Shift+P` cloak hotkey, and Violentmonkey menu commands.
- **24h Session Timeout Guard:** Detect expired Teams sessions and remembered Entra account tiles with hourly retry caps, password/MFA skip guards, and redacted diagnostic log export.
