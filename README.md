# canvas

Excalidraw-style infinite canvas with **per-user login** and **cloud-synced boards**. Sign in with an existing account and your boards follow you across browsers and devices. Scene changes are debounced (800 ms) and saved to MongoDB; only real content edits trigger a save (panning/zooming does not).

## Stack

- Next.js 16 (App Router, Turbopack default), React 19.2, TypeScript strict
- `@excalidraw/excalidraw` 0.18 as the canvas engine (loaded via `next/dynamic` with `ssr: false`)
- Tailwind CSS v4 for the toolbar chrome
- MongoDB (`mongodb` driver) for board storage
- Sessions via `jose` (signed JWT in an httpOnly cookie); passwords verified with `bcryptjs`

## Authentication & storage

- **Login only** — authenticates against the existing `users` collection (email + bcrypt `passwordHash`). There is no self-signup.
- Route protection lives in `proxy.ts` (Next 16's renamed middleware): unauthenticated requests to any app route are redirected to `/login`.
- Boards are stored in a dedicated `excalidraw_boards` collection, one document per board, scoped by `userId`. No other collection is written to.
- The Excalidraw **library** stays in `localStorage` (per browser); only boards sync.
- On first login in a browser, any boards left in `localStorage` by the old local-only version are imported once and then removed locally (so refreshes don't re-import them).

### Required environment variables (`.env.local`)

```bash
MONGODB_URI=mongodb+srv://...        # connection string
MONGODB_DB=deployment-board          # database name (default: deployment-board)
SESSION_SECRET=<32+ random chars>    # openssl rand -base64 32
```

`.env.local` is gitignored.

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

Set `MONGODB_URI`, `MONGODB_DB`, and `SESSION_SECRET` in the Vercel project's environment variables. Vercel autodetects Next.js otherwise.

## Features

- Full Excalidraw toolset (rectangle, ellipse, arrow, line, text, freedraw, eraser, …)
- **Cloud auto-save** per board, debounced 800 ms — only real content edits save; opening/panning/zooming a board does not (so boards don't jump around the sidebar)
- Best-effort flush on tab close/hide via a `keepalive` request
- **Multi-board sidebar** (left edge, collapsible)
  - `+ New` to create a board
  - Single-click switches; double-click renames
  - Hover row for duplicate (⧉) / delete (✕)
  - Boards sort by most-recently-edited; a sync indicator + account name + sign-out live in the footer
- **Local Libraries panel** — Excalidraw's built-in library drawer, with `libraryItems` persisted to `localStorage`
- **Mermaid → Excalidraw** — hamburger menu → "Mermaid to Excalidraw"; client-side, no API key
- Bottom toolbar: Light/Dark, Export PNG, Export JSON, Import `.excalidraw`, Clear board

### Data model

`excalidraw_boards` collection, one document per board:

```jsonc
{ "_id": ObjectId, "userId": "<users._id>", "name": "Board 1",
  "scene": { "elements": [...], "appState": {...}, "files": {...} },
  "createdAt": Date, "updatedAt": Date }
```

Browser-local keys: `excalidraw-library` (library items), `excalidraw-active-<userId>` (last open board), `excalidraw-migrated-<userId>` (one-time migration flag).

## API routes

| Route                  | Methods            | Purpose                          |
| ---------------------- | ------------------ | -------------------------------- |
| `/api/auth/login`      | POST               | Verify credentials, set session  |
| `/api/auth/logout`     | POST               | Clear session                    |
| `/api/auth/me`         | GET                | Current user (401 if none)       |
| `/api/boards`          | GET, POST          | List / create boards             |
| `/api/boards/[id]`     | GET, PUT, DELETE   | Read / update / delete a board   |
| `/api/boards/import`   | POST               | Bulk import (localStorage migration) |
