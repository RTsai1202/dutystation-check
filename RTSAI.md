# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

A digital duty-station checklist app for a Taiwanese fire station (車籠埔分隊). Replaces paper-based shift handover forms with a real-time synced interactive dashboard. All UI text is in Traditional Chinese (Taiwan).

## Commands

```bash
npm run dev      # Start dev server at http://localhost:3000
npm run build    # Production build to dist/
npm run preview  # Preview production build
npm test         # Unit tests (fake database, no network)
```

Tests run with `npm test` (`node:test` via `tsx`); `npm run test:live-templates` reads the live database, so it is not part of `npm test`. No linter is configured.

## Architecture

**Single-page React 19 app** built with Vite 6 and TypeScript. Tailwind CSS is loaded via CDN in `index.html` (not installed as a dependency).

### Key Files

- **`App.tsx`** (~1200 lines) — The main monolithic component containing nearly all app logic: password gate, checklist rendering, handover items management, work records, drag-and-drop, schedule editing, and trash/restore functionality.
- **`useFirebaseSync.ts`** — Custom hook for real-time Firebase RTDB sync. Uses `get()` for initial load + `onValue` listener for cross-device sync, and reports rejected writes. Read/write rules are in `syncStore.ts`.
- **`firebase.ts`** — Firebase app initialization. The API key here is a public frontend key (by design).
- **`constants.ts`** — Static task definitions for each shift period (08-12, 12-18, 18-22, 22-06). Tasks can be conditionally shown by day-of-week (`showOnDays`) or month (`showInMonths`).
- **`types.ts`** — All TypeScript interfaces: `TaskItem`, `ShiftSection`, `HandoverItem`, `StatusConfig`, `WorkRecord`, `TrashedItem`, etc.

### Components (`components/`)

- `CheckboxItem.tsx` — Individual checkbox task item
- `StatusDropdown.tsx` — Status selector for handover items
- `ScheduleEditor.tsx` — Modal for editing task schedules (days/months visibility)
- `WorkRecordModal.tsx` — Modal for managing work record templates

### Data Flow

Firebase RTDB path: `dutystation/` with sub-paths:
- `config/` — basic tasks, shift sections, status configs (editable by admin)
- `state/` — checked items and handover items (daily operational state)
- `workRecords/` and `workRecordGroups/` — work record templates
- `trash/` — soft-deleted handover items (auto-purged after 30 days)

Read/write rules live in `syncStore.ts` (tested with a fake database in `tests/`):

- Skip writes that equal what the app already holds.
- Write only the changed children of `state/` (checked items per key) with `update()`. `config/` is written whole when it changed, so an item moved between groups on another device is never lost or duplicated.
- Handover items and trash go in one `update()`, so completing and restoring on two devices cannot drop both entries.
- Clear buttons write the deletion directly (`clearChecks`), including checks this device has not received yet.
- Incoming snapshots wait until 2 seconds after the last local write, then the latest one is applied if it differs. `App.tsx` applies it in `useLayoutEffect` so typing never starts from a stale list.
- A rejected write shows a message; the database listener restores the previous content.

Task settings and arrays (handover items, work records, trash, radio inventory) are still written whole: the later write wins when two devices edit the same list before receiving each other's change.

## Deployment

GitHub Actions auto-deploys to GitHub Pages on push to `master`. Base path is `/dutystation-check/` (configured in `vite.config.ts`).

## Notes

- Login: Google sign-in only (`signInWithGoogle` in `firebase.ts`: popup first, redirect only when the popup is blocked; GitHub Pages is not Firebase Hosting, so redirect-first breaks on browsers that partition third-party storage). `browserLocalPersistence` keeps each device signed in. Which Google account may read/write lives only in the deployed RTDB rules, never in this public repo; the app treats PERMISSION_DENIED as "not the station account", shows a message and signs out. Nothing is read before sign-in (`useFirebaseSync(uid)`).
- RTDB rules: `database.rules.station.json` is the target (only the station Google account, `STATION_GOOGLE_EMAIL` placeholder filled in the Firebase console, may read/write; do not commit the real email). Rollout order and rollback are in `docs/登入改版上線清單.md`; do not deploy rules before every device has logged in.
- Do not hardcode Google Sheet/Drive links in `constants.ts`; links live in RTDB config (readable only after login).
- dnd-kit is used for drag-and-drop reordering of tasks, handover items, and work records
- Path alias `@/` maps to the project root
