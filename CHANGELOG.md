# Changelog

All notable changes to **Teams Status Pilot** are documented in this file.

## [1.0.2](https://github.com/aabaw/teams-status-pilot/compare/v1.0.1...v1.0.2) (2026-12-23)


### Bug Fixes

* **api:** propagate late-discovered UPS URLs and expand localized session prompts ([#6](https://github.com/aabaw/teams-status-pilot/issues/6)) ([1ca41c6](https://github.com/aabaw/teams-status-pilot/commit/1ca41c6b8e16cf8be47032bf1f8a93bcdb4070ad))
* **session-guard:** recover silent 401 storms and defer sign-in during live calls ([#4](https://github.com/aabaw/teams-status-pilot/issues/4)) ([80eab6a](https://github.com/aabaw/teams-status-pilot/commit/80eab6a832d3a817711e094106e6a104d76e018d))

## [1.0.1](https://github.com/aabaw/teams-status-pilot/compare/v1.0.0...v1.0.1) (2026-12-18)


### Bug Fixes

* make quick menu clickable, switch to drift-only presence, and ha… ([#2](https://github.com/aabaw/teams-status-pilot/issues/2)) ([0d92dc7](https://github.com/aabaw/teams-status-pilot/commit/0d92dc7185530039fde7396774dd3c418be297fc))

## [1.0.0](https://github.com/aabaw/teams-status-pilot/compare/v1.0.0...v1.0.0) (2026-12-18)


### Features

* **api:** add token interceptor, presence client, work hours sync, and session guard ([00b9e1d](https://github.com/aabaw/teams-status-pilot/commit/00b9e1d28d47f28d2e44c0137629267d7452e494))
* **engine:** add background engine, human simulator, and unit tests ([2006bc0](https://github.com/aabaw/teams-status-pilot/commit/2006bc0db97ba2c6d9389e9eaefc74f03ed93893))
* **engine:** add calendar auto-yield, wake recovery, scheduled notes, and backup store ([#14](https://github.com/aabaw/teams-status-pilot/issues/14)) ([37ac873](https://github.com/aabaw/teams-status-pilot/commit/37ac87311d187660495fa3d6148799b82c5d5c39))
* **engine:** add master pilot toggle and native schedule off-hours reset ([#7](https://github.com/aabaw/teams-status-pilot/issues/7)) ([24765db](https://github.com/aabaw/teams-status-pilot/commit/24765dbfb4c945afde222563703412f22c6d58c9))
* **release:** add 3D layered showcase banner and finalize v1.0.0 docs ([41dc15f](https://github.com/aabaw/teams-status-pilot/commit/41dc15fc132fecda0cdb2e8f8312417a013f6023))
* **release:** add build provenance attestations and v1.0.0 documentation ([#17](https://github.com/aabaw/teams-status-pilot/issues/17)) ([18ef5b9](https://github.com/aabaw/teams-status-pilot/commit/18ef5b9ccb6e7835dd3aac383bd24d07be70da44))
* **schedule:** add off-hours behavior selector and harden presence sync ([42bbf06](https://github.com/aabaw/teams-status-pilot/commit/42bbf063000f75ebcf48cd6f60ec603d1902f9c0))
* **storage:** add typed state store and macro presets ([af5e40f](https://github.com/aabaw/teams-status-pilot/commit/af5e40fd0ef2f803ec60e2bc531cbff6c66e67f2))
* **ui:** add pill quick menu, 60m sim meter, macro shortcuts, backup UI, and DOM tests ([#16](https://github.com/aabaw/teams-status-pilot/issues/16)) ([5b8ffc0](https://github.com/aabaw/teams-status-pilot/commit/5b8ffc0e303d6d8ad79695205c0c06bfc1b8391d))
* **ui:** build fluent shadow dom widget with macros and auto-hide ([491b8cd](https://github.com/aabaw/teams-status-pilot/commit/491b8cdf56376e881876bd8507a3d705f6ce3dc1))


### Bug Fixes

* **api:** discover presence tokens from storage, worker messages, and indexeddb ([d920606](https://github.com/aabaw/teams-status-pilot/commit/d920606431101fccb347b72763c761740c16e8cc))
* **api:** support regional /ups/&lt;region&gt; presence endpoints and headers ([3dcd48b](https://github.com/aabaw/teams-status-pilot/commit/3dcd48bb3617ed477e7bd12d04b46071a5068c6c))
* **engine:** only use csp-allowlisted trusted types policy names ([13101a9](https://github.com/aabaw/teams-status-pilot/commit/13101a9a1567f9f5e6a52748fee2ba8e1f1b9896))
* **engine:** prevent idle away flip, remove blob worker csp, and expand panel height ([#10](https://github.com/aabaw/teams-status-pilot/issues/10)) ([7079835](https://github.com/aabaw/teams-status-pilot/commit/7079835338083b599d684dbf4df5c340cb87207c))
* **engine:** wrap worker blob url in TrustedScriptURL policy ([0e39166](https://github.com/aabaw/teams-status-pilot/commit/0e3916680cca36184877ecb094fe85da1ab46090))
* **ui:** collapse open panel on outside click and Escape key ([#12](https://github.com/aabaw/teams-status-pilot/issues/12)) ([2e9378a](https://github.com/aabaw/teams-status-pilot/commit/2e9378a55719b36b6674ab09036d5c111d8c0026))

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
