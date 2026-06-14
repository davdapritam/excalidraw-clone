// Client-side helpers for talking to the boards/auth API. Imported by the
// (client) canvas component. On a 401 we throw `UnauthorizedError` so callers
// can bounce the user back to the login screen.

export type BoardMeta = {
  id: string;
  name: string;
  updatedAt: number;
  createdAt: number;
};

export type StoredScene = {
  elements: unknown[];
  appState: Record<string, unknown>;
  files: Record<string, unknown>;
};

export type CurrentUser = {
  id: string;
  name: string;
  email: string;
  role: string | null;
};

export class UnauthorizedError extends Error {
  constructor() {
    super("Not authenticated");
    this.name = "UnauthorizedError";
  }
}

async function jsonFetch<T>(input: string, init?: RequestInit): Promise<T> {
  const res = await fetch(input, init);
  if (res.status === 401) throw new UnauthorizedError();
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error ?? `Request failed (${res.status})`);
  }
  return res.json() as Promise<T>;
}

function jsonBody(body: unknown): RequestInit {
  return {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  };
}

// ─── Auth ────────────────────────────────────────────────────────────────

export async function fetchMe(): Promise<CurrentUser> {
  const { user } = await jsonFetch<{ user: CurrentUser }>("/api/auth/me");
  return user;
}

export async function logout(): Promise<void> {
  await fetch("/api/auth/logout", { method: "POST" });
}

// ─── Boards ──────────────────────────────────────────────────────────────

export async function listBoards(): Promise<BoardMeta[]> {
  const { boards } = await jsonFetch<{ boards: BoardMeta[] }>("/api/boards");
  return boards;
}

export async function getBoard(
  id: string
): Promise<{ meta: BoardMeta; scene: StoredScene }> {
  const { board } = await jsonFetch<{
    board: BoardMeta & { scene: StoredScene };
  }>(`/api/boards/${id}`);
  const { scene, ...meta } = board;
  return { meta, scene };
}

export async function createBoard(
  name: string,
  scene?: StoredScene
): Promise<BoardMeta> {
  const { board } = await jsonFetch<{ board: BoardMeta }>(
    "/api/boards",
    jsonBody({ name, scene })
  );
  return board;
}

export async function updateBoard(
  id: string,
  payload: { scene?: StoredScene; name?: string },
  opts?: { keepalive?: boolean }
): Promise<void> {
  await jsonFetch(`/api/boards/${id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    // `keepalive` lets the save complete even as the tab is unloading.
    keepalive: opts?.keepalive,
  });
}

export async function deleteBoard(id: string): Promise<void> {
  await jsonFetch(`/api/boards/${id}`, { method: "DELETE" });
}

export async function importBoards(
  boards: { name: string; scene: StoredScene; updatedAt?: number }[]
): Promise<BoardMeta[]> {
  const { boards: created } = await jsonFetch<{ boards: BoardMeta[] }>(
    "/api/boards/import",
    jsonBody({ boards })
  );
  return created;
}

// ─── One-time migration of legacy localStorage boards ──────────────────────

const LEGACY_BOARDS_INDEX_KEY = "excalidraw-boards";
const LEGACY_BOARD_KEY_PREFIX = "excalidraw-board-";
const LEGACY_SCENE_KEY = "excalidraw-scene";
const MIGRATION_LOCK_TTL_MS = 60_000;

function migratedFlagKey(userId: string) {
  return `excalidraw-migrated-${userId}`;
}
function migrationLockKey(userId: string) {
  return `excalidraw-migrating-${userId}`;
}

/**
 * Delete the old localStorage-only board data from THIS browser. We do this
 * right after a successful import so that refreshing never re-imports the same
 * boards (which would otherwise pile up duplicates on the account). The library
 * and our own bookkeeping keys are deliberately left untouched.
 */
function removeLegacyBoardKeys() {
  const toRemove: string[] = [LEGACY_BOARDS_INDEX_KEY, LEGACY_SCENE_KEY];
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (key && key.startsWith(LEGACY_BOARD_KEY_PREFIX)) toRemove.push(key);
  }
  for (const key of toRemove) localStorage.removeItem(key);
}

function readLegacyBoards(): {
  name: string;
  scene: StoredScene;
  updatedAt?: number;
}[] {
  const collected: { name: string; scene: StoredScene; updatedAt?: number }[] =
    [];
  try {
    const rawIndex = localStorage.getItem(LEGACY_BOARDS_INDEX_KEY);
    if (rawIndex) {
      const index = JSON.parse(rawIndex) as {
        boards?: { id: string; name: string; updatedAt?: number }[];
      };
      for (const b of index.boards ?? []) {
        const rawScene = localStorage.getItem(LEGACY_BOARD_KEY_PREFIX + b.id);
        if (!rawScene) continue;
        const scene = JSON.parse(rawScene) as StoredScene;
        if (scene && Array.isArray(scene.elements)) {
          collected.push({ name: b.name, scene, updatedAt: b.updatedAt });
        }
      }
    } else {
      // Even older single-scene key.
      const rawLegacy = localStorage.getItem(LEGACY_SCENE_KEY);
      if (rawLegacy) {
        const scene = JSON.parse(rawLegacy) as StoredScene;
        if (scene && Array.isArray(scene.elements)) {
          collected.push({ name: "Imported board", scene });
        }
      }
    }
  } catch {
    // Corrupt local data — nothing to migrate.
  }
  return collected;
}

/**
 * If this browser still holds boards saved by the old localStorage-only version,
 * push them into the user's cloud account exactly once, then delete the local
 * copies so a refresh can't re-import them.
 *
 * Edge cases handled:
 *  - Already migrated → no-op (and any stray legacy keys are swept up).
 *  - Two tabs loading at once → a short-lived lock prevents a double import.
 *  - Import fails → local data is kept and the lock released, so it retries.
 *  - Only empty boards locally → nothing is imported; legacy keys are cleared.
 */
export async function migrateLocalBoardsIfNeeded(
  userId: string
): Promise<BoardMeta[]> {
  if (typeof window === "undefined") return [];

  const doneKey = migratedFlagKey(userId);
  if (localStorage.getItem(doneKey)) {
    removeLegacyBoardKeys(); // sweep up anything left behind
    return [];
  }

  // Guard against two tabs migrating simultaneously.
  const now = Date.now();
  const lockKey = migrationLockKey(userId);
  const lockedAt = Number(localStorage.getItem(lockKey) || 0);
  if (lockedAt && now - lockedAt < MIGRATION_LOCK_TTL_MS) return [];
  localStorage.setItem(lockKey, String(now));

  try {
    // Only import boards that actually have content, so logging in on a fresh
    // browser doesn't create empty "Board 1" duplicates.
    const nonEmpty = readLegacyBoards().filter(
      (c) => (c.scene.elements?.length ?? 0) > 0
    );

    if (nonEmpty.length === 0) {
      removeLegacyBoardKeys();
      localStorage.setItem(doneKey, String(now));
      localStorage.removeItem(lockKey);
      return [];
    }

    const created = await importBoards(nonEmpty);
    // Success → remove local copies first, then mark done.
    removeLegacyBoardKeys();
    localStorage.setItem(doneKey, String(now));
    localStorage.removeItem(lockKey);
    return created;
  } catch (err) {
    // Keep local data and release the lock so the next load can retry.
    localStorage.removeItem(lockKey);
    throw err;
  }
}
