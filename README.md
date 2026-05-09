# canvas

Local-only Excalidraw-style infinite canvas. Single page, no backend, no auth, no sharing — every scene change is debounced (500 ms) into `localStorage` under the key `excalidraw-scene`.

## Stack

- Next.js 16 (App Router, Turbopack default), React 19.2, TypeScript strict
- `@excalidraw/excalidraw` 0.18 as the canvas engine (loaded via `next/dynamic` with `ssr: false`)
- Tailwind CSS v4 for the toolbar chrome

## Develop

```bash
npm install
npm run dev          # Webpack-based dev server (recommended)
# or
npm run dev:turbopack  # Turbopack — see note below
```

Open <http://localhost:3000>.

> **Why `dev` defaults to Webpack:** Next 16 ships Turbopack as the default dev bundler. On macOS, when Turbopack processes Excalidraw's bundled CSS (which transitively pulls in 9 font families), it spawns a separate Node child per PostCSS invocation — easily 100+ short-lived processes on first compile, each printing the harmless `MallocStackLogging` libsystem warning at exit. The process flood is enough to freeze low-RAM Macs even though the warning itself is benign. Webpack runs loaders in-process and is unaffected. `npm run build` still uses Turbopack (one-shot batch build, no flood).
>
> The repo committed `package-lock.json` (npm). If you prefer pnpm, delete `package-lock.json` and run `pnpm install` (then commit `pnpm-lock.yaml`).

## Build

```bash
npm run build
npm start
```

## Deploy to Vercel

```bash
npx vercel        # first time, links the project
npx vercel deploy # subsequent deploys
# or
npx vercel --prod
```

No environment variables required. No special config needed — Vercel autodetects Next.js.

## Features

- Full Excalidraw toolset (rectangle, ellipse, arrow, line, text, freedraw, eraser, …)
- Auto-save per board to `localStorage` on every change, debounced 500 ms
- Auto-load active board + saved library on mount
- **Multi-board sidebar** (left edge, collapsible)
  - `+ New` to create a board
  - Single-click switches; double-click renames
  - Hover row for duplicate (⧉) / delete (✕)
  - Boards sort by most-recently-edited
- **Local Libraries panel** — Excalidraw's built-in library drawer, with `libraryItems` persisted to `localStorage` so saved shapes and any installed library packs survive reloads
- **Mermaid → Excalidraw** — open the hamburger menu → "Mermaid to Excalidraw"; runs purely client-side, no API key
- Top-right toolbar:
  - **Light/Dark** — toggles `theme` prop on Excalidraw
  - **Export PNG** / **Export JSON** — filename uses the board name
  - **Import** — load a `.excalidraw` file into the current board
  - **Clear** — wipes only the current board (confirms first)

### Storage layout

| Key                         | Value                                                      |
| --------------------------- | ---------------------------------------------------------- |
| `excalidraw-boards`         | `{ activeId, boards: [{ id, name, updatedAt }] }`          |
| `excalidraw-board-<id>`     | Per-board `{ elements, appState, files }`                  |
| `excalidraw-library`        | Saved library items (shared across boards)                 |
| `excalidraw-scene` (legacy) | Auto-migrated to a single board on first run, then deleted |

## Why a single page

Per task: one route (`/`), one component file (`app/page.tsx`). Multiple boards are intentionally unsupported — round-trip via Export/Import JSON if you need them.

## Out of scope

No accounts, no sync, no sharing, no API routes, no analytics. If you want any of that, this is the wrong starting point.
