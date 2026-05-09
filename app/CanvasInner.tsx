"use client";

import "@excalidraw/excalidraw/index.css";

import {
  Excalidraw,
  MainMenu,
  TTDDialogTrigger,
  exportToBlob,
  loadFromBlob,
  serializeAsJSON,
  useHandleLibrary,
} from "@excalidraw/excalidraw";
import type {
  AppState,
  BinaryFiles,
  ExcalidrawImperativeAPI,
  ExcalidrawInitialDataState,
  LibraryItems,
} from "@excalidraw/excalidraw/types";
import type { OrderedExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type ReactNode,
} from "react";

const BOARDS_INDEX_KEY = "excalidraw-boards";
const BOARD_KEY_PREFIX = "excalidraw-board-";
const LIBRARY_KEY = "excalidraw-library";
const LEGACY_SCENE_KEY = "excalidraw-scene";
const SAVE_DEBOUNCE_MS = 500;

type Theme = "light" | "dark";

type BoardMeta = {
  id: string;
  name: string;
  updatedAt: number;
};

type BoardsIndex = {
  activeId: string;
  boards: BoardMeta[];
};

type StoredScene = {
  elements: readonly OrderedExcalidrawElement[];
  appState: Partial<AppState>;
  files: BinaryFiles;
};

type ModalRequest =
  | {
      kind: "alert";
      title?: string;
      message: string;
      resolve: () => void;
    }
  | {
      kind: "confirm";
      title?: string;
      message: string;
      confirmLabel: string;
      cancelLabel: string;
      destructive: boolean;
      resolve: (ok: boolean) => void;
    };

const EMPTY_SCENE: StoredScene = { elements: [], appState: {}, files: {} };

function newId() {
  return typeof crypto !== "undefined" && crypto.randomUUID
    ? crypto.randomUUID()
    : `b_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function readBoardsIndex(): BoardsIndex | null {
  try {
    const raw = localStorage.getItem(BOARDS_INDEX_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as BoardsIndex;
    if (!parsed?.activeId || !Array.isArray(parsed.boards)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeBoardsIndex(index: BoardsIndex) {
  localStorage.setItem(BOARDS_INDEX_KEY, JSON.stringify(index));
}

function readScene(boardId: string): StoredScene {
  try {
    const raw = localStorage.getItem(BOARD_KEY_PREFIX + boardId);
    if (!raw) return EMPTY_SCENE;
    const parsed = JSON.parse(raw) as StoredScene;
    if (!parsed || !Array.isArray(parsed.elements)) return EMPTY_SCENE;
    return parsed;
  } catch {
    return EMPTY_SCENE;
  }
}

function writeScene(boardId: string, scene: StoredScene) {
  localStorage.setItem(BOARD_KEY_PREFIX + boardId, JSON.stringify(scene));
}

function deleteSceneStorage(boardId: string) {
  localStorage.removeItem(BOARD_KEY_PREFIX + boardId);
}

function readLibrary(): LibraryItems {
  try {
    const raw = localStorage.getItem(LIBRARY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as LibraryItems) : [];
  } catch {
    return [];
  }
}

function writeLibrary(items: LibraryItems) {
  localStorage.setItem(LIBRARY_KEY, JSON.stringify(items));
}

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function bootstrapIndex(): BoardsIndex {
  const existing = readBoardsIndex();
  if (existing && existing.boards.length > 0) return existing;

  // Migrate legacy single-scene key, if present.
  let legacyScene: StoredScene | null = null;
  try {
    const raw = localStorage.getItem(LEGACY_SCENE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as StoredScene;
      if (parsed && Array.isArray(parsed.elements)) legacyScene = parsed;
    }
  } catch {
    // ignore — just create a fresh board
  }

  const id = newId();
  const board: BoardMeta = {
    id,
    name: legacyScene ? "Untitled" : "Board 1",
    updatedAt: Date.now(),
  };
  writeScene(id, legacyScene ?? EMPTY_SCENE);
  if (legacyScene) localStorage.removeItem(LEGACY_SCENE_KEY);

  const index: BoardsIndex = { activeId: id, boards: [board] };
  writeBoardsIndex(index);
  return index;
}

export default function CanvasInner() {
  const apiRef = useRef<ExcalidrawImperativeAPI | null>(null);
  const sceneSaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latestScene = useRef<StoredScene>(EMPTY_SCENE);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [excalidrawAPI, setExcalidrawAPI] =
    useState<ExcalidrawImperativeAPI | null>(null);
  const [index, setIndex] = useState<BoardsIndex | null>(null);
  const [boardKey, setBoardKey] = useState(0);
  const [initialData, setInitialData] =
    useState<ExcalidrawInitialDataState | null>(null);
  const [theme, setTheme] = useState<Theme>("light");
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [modal, setModal] = useState<ModalRequest | null>(null);

  const showAlert = useCallback(
    (message: string, opts?: { title?: string }) =>
      new Promise<void>((resolve) => {
        setModal({
          kind: "alert",
          title: opts?.title,
          message,
          resolve,
        });
      }),
    []
  );

  const showConfirm = useCallback(
    (
      message: string,
      opts?: {
        title?: string;
        confirmLabel?: string;
        cancelLabel?: string;
        destructive?: boolean;
      }
    ) =>
      new Promise<boolean>((resolve) => {
        setModal({
          kind: "confirm",
          title: opts?.title,
          message,
          confirmLabel: opts?.confirmLabel ?? "Confirm",
          cancelLabel: opts?.cancelLabel ?? "Cancel",
          destructive: opts?.destructive ?? false,
          resolve,
        });
      }),
    []
  );

  const closeModal = useCallback(
    (result: boolean) => {
      setModal((current) => {
        if (!current) return null;
        if (current.kind === "alert") {
          (current.resolve as () => void)();
        } else {
          (current.resolve as (ok: boolean) => void)(result);
        }
        return null;
      });
    },
    []
  );

  // Wire library persistence + community-library install flow.
  // Reads from / writes to localStorage; the hook also handles URL-based
  // installs from libraries.excalidraw.com.
  useHandleLibrary({
    excalidrawAPI,
    adapter: useMemo(
      () => ({
        load: async () => ({ libraryItems: readLibrary() }),
        save: async ({ libraryItems }) => writeLibrary(libraryItems),
      }),
      []
    ),
  });

  // Bootstrap: load (or create) the boards index, then load the active board.
  // Library is loaded by useHandleLibrary above (independent of boards).
  useEffect(() => {
    const idx = bootstrapIndex();
    const scene = readScene(idx.activeId);

    latestScene.current = scene;
    const storedTheme = scene.appState?.theme;
    if (storedTheme === "light" || storedTheme === "dark") {
      setTheme(storedTheme);
    }
    setInitialData({
      elements: scene.elements as OrderedExcalidrawElement[],
      appState: scene.appState,
      files: scene.files,
      scrollToContent: true,
    });
    setIndex(idx);

    return () => {
      if (sceneSaveTimer.current) clearTimeout(sceneSaveTimer.current);
    };
  }, []);

  const flushScene = useCallback((boardId: string, scene: StoredScene) => {
    if (sceneSaveTimer.current) {
      clearTimeout(sceneSaveTimer.current);
      sceneSaveTimer.current = null;
    }
    writeScene(boardId, scene);
    setIndex((prev) => {
      if (!prev) return prev;
      const next = {
        ...prev,
        boards: prev.boards.map((b) =>
          b.id === boardId ? { ...b, updatedAt: Date.now() } : b
        ),
      };
      writeBoardsIndex(next);
      return next;
    });
  }, []);

  const handleChange = useCallback(
    (
      elements: readonly OrderedExcalidrawElement[],
      appState: AppState,
      files: BinaryFiles
    ) => {
      const activeId = index?.activeId;
      if (!activeId) return;

      latestScene.current = {
        elements,
        appState: {
          viewBackgroundColor: appState.viewBackgroundColor,
          theme: appState.theme,
          gridSize: appState.gridSize,
          zoom: appState.zoom,
          scrollX: appState.scrollX,
          scrollY: appState.scrollY,
        },
        files,
      };
      if (sceneSaveTimer.current) clearTimeout(sceneSaveTimer.current);
      sceneSaveTimer.current = setTimeout(() => {
        flushScene(activeId, latestScene.current);
      }, SAVE_DEBOUNCE_MS);
    },
    [index?.activeId, flushScene]
  );

  // ────────── Board operations ──────────

  const switchBoard = useCallback(
    (id: string) => {
      if (!index || id === index.activeId) return;
      // Persist current board synchronously before swapping.
      flushScene(index.activeId, latestScene.current);

      const scene = readScene(id);
      latestScene.current = scene;
      const storedTheme = scene.appState?.theme;
      if (storedTheme === "light" || storedTheme === "dark") {
        setTheme(storedTheme);
      }
      setInitialData({
        elements: scene.elements as OrderedExcalidrawElement[],
        appState: scene.appState,
        files: scene.files,
        scrollToContent: true,
      });
      const next = { ...index, activeId: id };
      writeBoardsIndex(next);
      setIndex(next);
      setBoardKey((k) => k + 1);
    },
    [index, flushScene]
  );

  const createBoard = useCallback(() => {
    if (!index) return;
    flushScene(index.activeId, latestScene.current);

    const id = newId();
    const name = `Board ${index.boards.length + 1}`;
    const meta: BoardMeta = { id, name, updatedAt: Date.now() };
    writeScene(id, EMPTY_SCENE);

    latestScene.current = EMPTY_SCENE;
    setInitialData({
      elements: [],
      appState: {},
      files: {},
    });
    const next: BoardsIndex = {
      activeId: id,
      boards: [...index.boards, meta],
    };
    writeBoardsIndex(next);
    setIndex(next);
    setBoardKey((k) => k + 1);
  }, [index, flushScene]);

  const duplicateBoard = useCallback(
    (id: string) => {
      if (!index) return;
      const source = index.boards.find((b) => b.id === id);
      if (!source) return;

      // If duplicating the active board, persist first to capture in-flight edits.
      const scene =
        id === index.activeId ? latestScene.current : readScene(id);

      const newBoardId = newId();
      const meta: BoardMeta = {
        id: newBoardId,
        name: `${source.name} copy`,
        updatedAt: Date.now(),
      };
      writeScene(newBoardId, scene);

      const next: BoardsIndex = {
        ...index,
        boards: [...index.boards, meta],
      };
      writeBoardsIndex(next);
      setIndex(next);
    },
    [index]
  );

  const deleteBoard = useCallback(
    async (id: string) => {
      if (!index) return;
      if (index.boards.length === 1) {
        await showAlert("This is your only board — create another before deleting it.", {
          title: "Last board",
        });
        return;
      }
      const target = index.boards.find((b) => b.id === id);
      if (!target) return;
      const ok = await showConfirm(
        `Delete "${target.name}"? Its drawings will be lost.`,
        {
          title: "Delete board?",
          confirmLabel: "Delete",
          destructive: true,
        }
      );
      if (!ok) return;
      deleteSceneStorage(id);
      const remaining = index.boards.filter((b) => b.id !== id);
      const nextActive =
        id === index.activeId ? remaining[0].id : index.activeId;
      const next: BoardsIndex = { activeId: nextActive, boards: remaining };
      writeBoardsIndex(next);
      setIndex(next);

      if (id === index.activeId) {
        const scene = readScene(nextActive);
        latestScene.current = scene;
        setInitialData({
          elements: scene.elements as OrderedExcalidrawElement[],
          appState: scene.appState,
          files: scene.files,
          scrollToContent: true,
        });
        setBoardKey((k) => k + 1);
      }
    },
    [index, showAlert, showConfirm]
  );

  const startRename = useCallback((board: BoardMeta) => {
    setRenamingId(board.id);
    setRenameDraft(board.name);
  }, []);

  const commitRename = useCallback(() => {
    if (!index || !renamingId) return;
    const trimmed = renameDraft.trim();
    if (!trimmed) {
      setRenamingId(null);
      return;
    }
    const next: BoardsIndex = {
      ...index,
      boards: index.boards.map((b) =>
        b.id === renamingId ? { ...b, name: trimmed } : b
      ),
    };
    writeBoardsIndex(next);
    setIndex(next);
    setRenamingId(null);
  }, [index, renamingId, renameDraft]);

  // ────────── Toolbar actions ──────────

  const exportPNG = useCallback(async () => {
    const api = apiRef.current;
    if (!api) return;
    const elements = api.getSceneElements();
    if (elements.length === 0) {
      await showAlert("There's nothing to export yet — draw something first.", {
        title: "Empty canvas",
      });
      return;
    }
    const blob = await exportToBlob({
      elements,
      appState: { ...api.getAppState(), exportWithDarkMode: theme === "dark" },
      files: api.getFiles(),
      mimeType: "image/png",
    });
    const name = currentBoardName(index) || "canvas";
    downloadBlob(blob, `${name}-${Date.now()}.png`);
  }, [theme, index, showAlert]);

  const exportJSON = useCallback(() => {
    const api = apiRef.current;
    if (!api) return;
    const json = serializeAsJSON(
      api.getSceneElements(),
      api.getAppState(),
      api.getFiles(),
      "local"
    );
    const name = currentBoardName(index) || "canvas";
    downloadBlob(
      new Blob([json], { type: "application/vnd.excalidraw+json" }),
      `${name}-${Date.now()}.excalidraw`
    );
  }, [index]);

  const triggerImport = useCallback(() => {
    fileInputRef.current?.click();
  }, []);

  const handleImportFile = useCallback(
    async (e: ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      e.target.value = "";
      if (!file) return;
      const api = apiRef.current;
      if (!api) return;
      try {
        const data = await loadFromBlob(file, api.getAppState(), null);
        api.updateScene({
          elements: data.elements,
          appState: data.appState,
        });
        if (data.files) api.addFiles(Object.values(data.files));
      } catch (err) {
        console.error(err);
        await showAlert(
          "That file couldn't be imported. Make sure it's a valid .excalidraw or JSON file.",
          { title: "Import failed" }
        );
      }
    },
    [showAlert]
  );

  const clearCanvas = useCallback(async () => {
    const ok = await showConfirm(
      "Clear the current board? Everything on it will be removed.",
      {
        title: "Clear board?",
        confirmLabel: "Clear",
        destructive: true,
      }
    );
    if (!ok) return;
    const api = apiRef.current;
    if (!api || !index) return;
    api.resetScene();
    latestScene.current = EMPTY_SCENE;
    flushScene(index.activeId, EMPTY_SCENE);
  }, [index, flushScene, showConfirm]);

  const toggleTheme = useCallback(() => {
    setTheme((t) => (t === "light" ? "dark" : "light"));
  }, []);

  const sortedBoards = useMemo(() => {
    if (!index) return [];
    return [...index.boards].sort((a, b) => b.updatedAt - a.updatedAt);
  }, [index]);

  // Sync our `dark` class onto <html> so Tailwind's class-based dark variant
  // fires on all our chrome (Excalidraw drives its own theme via the `theme` prop).
  useEffect(() => {
    const root = document.documentElement;
    if (theme === "dark") root.classList.add("dark");
    else root.classList.remove("dark");
  }, [theme]);

  const ready = index !== null && initialData !== null;

  // Tailwind class fragments — composed inline below so they're easy to tweak.
  const iconBtn =
    "inline-flex h-9 w-9 items-center justify-center rounded-lg text-slate-700 " +
    "transition-all duration-150 ease-out " +
    "hover:bg-slate-100 hover:text-slate-900 active:scale-[0.96] " +
    "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-500/40 " +
    "dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white";

  const dangerBtn =
    "inline-flex h-9 w-9 items-center justify-center rounded-lg text-rose-600 " +
    "transition-all duration-150 ease-out " +
    "hover:bg-rose-50 active:scale-[0.96] " +
    "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500/40 " +
    "dark:text-rose-400 dark:hover:bg-rose-500/10";

  return (
    <main className="relative flex h-full w-full text-slate-900 dark:text-slate-100">
      {/* ─── Sidebar (flex item — pushes the canvas, doesn't overlay it) ── */}
      <aside
        className={
          "shrink-0 overflow-hidden border-r " +
          "border-slate-200/70 bg-white/85 backdrop-blur-xl " +
          "shadow-[0_8px_24px_-12px_rgba(15,23,42,0.08)] " +
          "dark:border-slate-800/60 dark:bg-slate-950/80 " +
          "canvas-chrome-fade"
        }
        style={{
          width: sidebarOpen ? 256 : 0,
          transition: "width 280ms cubic-bezier(0.16, 1, 0.3, 1)",
        }}
      >
        {/* Inner pane has fixed width so it doesn't reflow during the slide */}
        <div className="flex h-full flex-col" style={{ width: 256 }}>
          <header className="flex items-center justify-between px-4 pt-4 pb-3">
            <div className="flex items-center gap-2">
              <span className="inline-flex h-6 w-6 items-center justify-center rounded-md bg-accent-500/15 text-accent-600 dark:text-accent-400">
                <Icon>
                  <rect x="3" y="3" width="18" height="18" rx="3" />
                  <path d="M3 9h18M9 3v18" />
                </Icon>
              </span>
              <h2 className="text-[13px] font-semibold tracking-tight text-slate-900 dark:text-white">
                Boards
              </h2>
            </div>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={createBoard}
                title="New board"
                className="inline-flex items-center gap-1 rounded-md bg-accent-600 px-2.5 py-1.5 text-[11px] font-medium text-white shadow-sm transition-all duration-150 ease-out hover:bg-accent-500 hover:shadow active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-500/40"
              >
                <Icon className="h-3.5 w-3.5">
                  <path d="M12 5v14M5 12h14" />
                </Icon>
                New
              </button>
              <button
                type="button"
                onClick={() => setSidebarOpen(false)}
                title="Hide boards"
                aria-label="Hide boards"
                className="inline-flex h-7 w-7 items-center justify-center rounded-md text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-500/40 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-white"
              >
                <Icon className="h-3.5 w-3.5">
                  <path d="M15 18l-6-6 6-6" />
                </Icon>
              </button>
            </div>
          </header>

        <ul className="boards-scroll flex-1 overflow-y-auto px-2 pb-2">
          {sortedBoards.map((b) => {
            const active = index?.activeId === b.id;
            const isRenaming = renamingId === b.id;
            return (
              <li
                key={b.id}
                className="group relative my-0.5"
                onDoubleClick={() => !isRenaming && startRename(b)}
              >
                {/* Active accent bar */}
                <span
                  className={
                    "pointer-events-none absolute left-0 top-1/2 h-5 w-[3px] -translate-y-1/2 rounded-r-full transition-all duration-200 " +
                    (active ? "bg-accent-500 opacity-100" : "opacity-0")
                  }
                />
                {isRenaming ? (
                  <input
                    autoFocus
                    value={renameDraft}
                    onChange={(e) => setRenameDraft(e.target.value)}
                    onBlur={commitRename}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") commitRename();
                      if (e.key === "Escape") setRenamingId(null);
                    }}
                    className="ml-2 w-[calc(100%-0.5rem)] rounded-md border border-accent-500/40 bg-white px-2 py-1.5 text-sm text-slate-900 shadow-sm outline-none ring-2 ring-accent-500/20 dark:bg-slate-900 dark:text-slate-100"
                  />
                ) : (
                  <button
                    type="button"
                    onClick={() => switchBoard(b.id)}
                    title={b.name}
                    className={
                      "ml-2 flex w-[calc(100%-0.5rem)] items-center gap-2 rounded-md px-2.5 py-2 text-sm transition-colors " +
                      (active
                        ? "bg-accent-500/10 text-slate-900 dark:bg-accent-500/15 dark:text-white"
                        : "text-slate-600 hover:bg-slate-100/80 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800/60 dark:hover:text-slate-100")
                    }
                  >
                    <span className="truncate flex-1 text-left">{b.name}</span>
                    {active && (
                      <span className="text-[10px] font-medium uppercase tracking-wider text-accent-600 dark:text-accent-400">
                        Active
                      </span>
                    )}
                  </button>
                )}
                {!isRenaming && (
                  <div
                    className="absolute right-1.5 top-1/2 hidden -translate-y-1/2 items-center gap-0.5 rounded-md bg-white/95 p-0.5 shadow-sm backdrop-blur group-hover:flex dark:bg-slate-900/95"
                  >
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        startRename(b);
                      }}
                      title="Rename"
                      className="inline-flex h-6 w-6 items-center justify-center rounded text-slate-500 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-white"
                    >
                      <Icon className="h-3.5 w-3.5">
                        <path d="M12 20h9" />
                        <path d="M16.5 3.5a2.121 2.121 0 1 1 3 3L7 19l-4 1 1-4Z" />
                      </Icon>
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        duplicateBoard(b.id);
                      }}
                      title="Duplicate"
                      className="inline-flex h-6 w-6 items-center justify-center rounded text-slate-500 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-white"
                    >
                      <Icon className="h-3.5 w-3.5">
                        <rect x="9" y="9" width="13" height="13" rx="2" />
                        <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
                      </Icon>
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        deleteBoard(b.id);
                      }}
                      title="Delete"
                      className="inline-flex h-6 w-6 items-center justify-center rounded text-rose-600 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-500/10"
                    >
                      <Icon className="h-3.5 w-3.5">
                        <path d="M3 6h18M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2m3 0v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" />
                      </Icon>
                    </button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
          <footer className="border-t border-slate-200/70 px-4 py-2.5 text-[11px] text-slate-500 dark:border-slate-800/60 dark:text-slate-500">
            <span className="inline-flex items-center gap-1.5">
              <span className="inline-block h-1.5 w-1.5 rounded-full bg-emerald-500" />
              {sortedBoards.length} board
              {sortedBoards.length === 1 ? "" : "s"} · stored locally
            </span>
          </footer>
        </div>
      </aside>

      {/* ─── Canvas area (flex-1) ───────────────────────────────────────── */}
      <div className="relative h-full flex-1">
        {/* "Show boards" — only when sidebar is collapsed.
            Positioned right of Excalidraw's hamburger menu (top-left). */}
        {!sidebarOpen && (
          <button
            type="button"
            onClick={() => setSidebarOpen(true)}
            title="Show boards"
            aria-label="Show boards"
            className={
              "absolute top-4 z-30 inline-flex h-9 items-center gap-1.5 rounded-lg " +
              "border border-slate-200/70 bg-white/85 px-2.5 text-xs font-medium text-slate-700 shadow-sm backdrop-blur-xl " +
              "transition-all duration-150 ease-out " +
              "hover:bg-white hover:shadow active:scale-[0.97] " +
              "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-500/40 " +
              "dark:border-slate-800/60 dark:bg-slate-900/85 dark:text-slate-300 dark:hover:bg-slate-900 canvas-chrome-fade"
            }
            style={{ left: 60 }}
          >
            <Icon className="h-3.5 w-3.5">
              <rect x="3" y="3" width="18" height="18" rx="3" />
              <path d="M9 3v18" />
            </Icon>
            Boards
          </button>
        )}

        {/* ─── Bottom-center toolbar dock ─────────────────────────────── */}
        <div
          className={
            "pointer-events-none absolute inset-x-0 bottom-5 z-10 flex justify-center"
          }
        >
          <div
            className={
              "pointer-events-auto canvas-chrome-fade " +
              "flex items-center gap-0.5 rounded-2xl border border-slate-200/70 bg-white/85 p-1.5 " +
              "shadow-[0_12px_32px_-12px_rgba(15,23,42,0.25)] backdrop-blur-xl " +
              "dark:border-slate-800/60 dark:bg-slate-900/85"
            }
          >
        <button
          type="button"
          onClick={toggleTheme}
          className={iconBtn}
          title={theme === "light" ? "Switch to dark" : "Switch to light"}
          aria-label="Toggle theme"
        >
          {theme === "light" ? (
            <Icon>
              <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79Z" />
            </Icon>
          ) : (
            <Icon>
              <circle cx="12" cy="12" r="4" />
              <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41" />
            </Icon>
          )}
        </button>

        <span className="mx-0.5 h-5 w-px bg-slate-200 dark:bg-slate-700" />

        <button
          type="button"
          onClick={exportPNG}
          className={iconBtn}
          title="Export PNG"
          aria-label="Export PNG"
        >
          <Icon>
            <rect x="3" y="3" width="18" height="18" rx="2" />
            <circle cx="8.5" cy="8.5" r="1.5" />
            <path d="M21 15l-5-5L5 21" />
          </Icon>
        </button>
        <button
          type="button"
          onClick={exportJSON}
          className={iconBtn}
          title="Export JSON (.excalidraw)"
          aria-label="Export JSON"
        >
          <Icon>
            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
            <path d="M7 10l5 5 5-5" />
            <path d="M12 15V3" />
          </Icon>
        </button>
        <button
          type="button"
          onClick={triggerImport}
          className={iconBtn}
          title="Import .excalidraw"
          aria-label="Import"
        >
          <Icon>
            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
            <path d="M17 8l-5-5-5 5" />
            <path d="M12 3v12" />
          </Icon>
        </button>

        <span className="mx-0.5 h-5 w-px bg-slate-200 dark:bg-slate-700" />

        <button
          type="button"
          onClick={clearCanvas}
          className={dangerBtn}
          title="Clear current board"
          aria-label="Clear current board"
        >
            <Icon>
              <path d="M3 6h18M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2m3 0v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" />
              <path d="M10 11v6M14 11v6" />
            </Icon>
          </button>
          </div>
        </div>

        <input
          ref={fileInputRef}
          type="file"
          accept=".excalidraw,application/json"
          className="hidden"
          onChange={handleImportFile}
        />

        <div className="h-full w-full">
          {ready && (
            <Excalidraw
              key={boardKey}
              initialData={initialData}
              theme={theme}
              onChange={handleChange}
              libraryReturnUrl={
                typeof window !== "undefined"
                  ? window.location.origin
                  : undefined
              }
              excalidrawAPI={(api) => {
                apiRef.current = api;
                setExcalidrawAPI(api);
              }}
            >
              <MainMenu>
                <MainMenu.DefaultItems.LoadScene />
                <MainMenu.DefaultItems.SaveAsImage />
                <MainMenu.DefaultItems.ChangeCanvasBackground />
                <MainMenu.Separator />
                <TTDDialogTrigger />
                <MainMenu.Separator />
                <MainMenu.DefaultItems.Help />
              </MainMenu>
            </Excalidraw>
          )}
        </div>
      </div>

      {modal && <Modal request={modal} onClose={closeModal} />}
    </main>
  );
}

function Modal({
  request,
  onClose,
}: {
  request: ModalRequest;
  onClose: (result: boolean) => void;
}) {
  const primaryRef = useRef<HTMLButtonElement | null>(null);
  const cancelRef = useRef<HTMLButtonElement | null>(null);

  // Focus the safer choice: Cancel for destructive confirms, primary otherwise.
  useEffect(() => {
    const target =
      request.kind === "confirm" && request.destructive
        ? cancelRef.current
        : primaryRef.current;
    target?.focus();
  }, [request]);

  // Esc cancels; Enter confirms (when not focused on a button already, browsers
  // already trigger Enter on the focused button).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose(false);
      } else if (e.key === "Enter") {
        const isButton =
          document.activeElement?.tagName === "BUTTON" &&
          (document.activeElement as HTMLElement).closest("[data-modal-card]");
        if (isButton) return; // let the focused button handle it
        e.preventDefault();
        onClose(true);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  const isConfirm = request.kind === "confirm";
  const destructive = isConfirm && request.destructive;

  const primaryClass = destructive
    ? "inline-flex h-9 items-center justify-center rounded-lg bg-rose-600 px-3.5 text-[13px] font-medium text-white shadow-sm transition-all duration-150 ease-out hover:bg-rose-500 active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500/40"
    : "inline-flex h-9 items-center justify-center rounded-lg bg-accent-600 px-3.5 text-[13px] font-medium text-white shadow-sm transition-all duration-150 ease-out hover:bg-accent-500 active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-500/40";

  const ghostClass =
    "inline-flex h-9 items-center justify-center rounded-lg border border-slate-200/70 bg-white/60 px-3.5 text-[13px] font-medium text-slate-700 transition-all duration-150 ease-out hover:bg-white active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-500/40 dark:border-slate-700/60 dark:bg-slate-800/60 dark:text-slate-200 dark:hover:bg-slate-800";

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby={request.title ? "modal-title" : undefined}
      aria-describedby="modal-message"
      className="modal-backdrop fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-sm"
      onMouseDown={(e) => {
        // Click outside closes alerts; for confirms, force an explicit choice.
        if (e.target === e.currentTarget && !isConfirm) onClose(false);
      }}
    >
      <div
        data-modal-card
        className="modal-card w-full max-w-sm rounded-2xl border border-slate-200/70 bg-white p-5 shadow-[0_24px_60px_-20px_rgba(15,23,42,0.45)] dark:border-slate-800/60 dark:bg-slate-900"
      >
        <div className="flex items-start gap-3">
          <span
            className={
              "mt-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full " +
              (destructive
                ? "bg-rose-50 text-rose-600 dark:bg-rose-500/10 dark:text-rose-400"
                : "bg-accent-50 text-accent-600 dark:bg-accent-500/10 dark:text-accent-400")
            }
          >
            {destructive ? (
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={2}
                strokeLinecap="round"
                strokeLinejoin="round"
                className="h-4 w-4"
                aria-hidden="true"
              >
                <path d="M12 9v4M12 17h.01M10.29 3.86l-8.18 14.18A2 2 0 0 0 3.83 21h16.34a2 2 0 0 0 1.72-2.96L13.71 3.86a2 2 0 0 0-3.42 0Z" />
              </svg>
            ) : (
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={2}
                strokeLinecap="round"
                strokeLinejoin="round"
                className="h-4 w-4"
                aria-hidden="true"
              >
                <circle cx="12" cy="12" r="10" />
                <path d="M12 16v-4M12 8h.01" />
              </svg>
            )}
          </span>
          <div className="min-w-0 flex-1">
            {request.title && (
              <h3
                id="modal-title"
                className="text-[15px] font-semibold tracking-tight text-slate-900 dark:text-white"
              >
                {request.title}
              </h3>
            )}
            <p
              id="modal-message"
              className="mt-1 text-[13px] leading-relaxed text-slate-600 dark:text-slate-400"
            >
              {request.message}
            </p>
          </div>
        </div>

        <div className="mt-5 flex justify-end gap-2">
          {isConfirm && (
            <button
              ref={cancelRef}
              type="button"
              onClick={() => onClose(false)}
              className={ghostClass}
            >
              {request.cancelLabel}
            </button>
          )}
          <button
            ref={primaryRef}
            type="button"
            onClick={() => onClose(true)}
            className={primaryClass}
          >
            {isConfirm ? request.confirmLabel : "OK"}
          </button>
        </div>
      </div>
    </div>
  );
}

function Icon({
  children,
  className = "",
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`h-4 w-4 ${className}`}
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

function currentBoardName(index: BoardsIndex | null): string | null {
  if (!index) return null;
  const b = index.boards.find((x) => x.id === index.activeId);
  return b?.name ?? null;
}
