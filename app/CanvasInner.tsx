"use client";

import "@excalidraw/excalidraw/index.css";

import {
  Excalidraw,
  MainMenu,
  TTDDialogTrigger,
  exportToBlob,
  getSceneVersion,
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

import {
  type BoardMeta,
  type CurrentUser,
  type StoredScene,
  UnauthorizedError,
  createBoard as apiCreateBoard,
  deleteBoard as apiDeleteBoard,
  getBoard,
  importBoards,
  listBoards,
  logout as apiLogout,
  fetchMe,
  migrateLocalBoardsIfNeeded,
  updateBoard,
} from "./cloudStore";

const LIBRARY_KEY = "excalidraw-library";
const SAVE_DEBOUNCE_MS = 800;

type Theme = "light" | "dark";
type SyncState = "idle" | "saving" | "saved" | "error";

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

function activePrefKey(userId: string) {
  return `excalidraw-active-${userId}`;
}

// ─── Library persistence (kept local to this browser) ──────────────────────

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

// A signature that changes only when the drawing's *content* changes
// (elements or embedded files) — not when the viewport scrolls/zooms. Used to
// avoid re-saving / reordering a board just because you opened or panned it.
function contentSignature(
  elements: readonly OrderedExcalidrawElement[],
  files: BinaryFiles | Record<string, unknown>
): string {
  return `${getSceneVersion(elements)}:${Object.keys(files).length}`;
}

// Persisted appState bits that are worth saving but should NOT bump the board's
// position in the sidebar (theme, background, grid).
function appStateSignature(appState: Partial<AppState>): string {
  return [
    appState.theme,
    appState.viewBackgroundColor,
    appState.gridSize,
  ].join("|");
}

function sceneToInitialData(
  scene: StoredScene,
  scrollToContent = true
): ExcalidrawInitialDataState {
  return {
    elements: scene.elements as unknown as OrderedExcalidrawElement[],
    appState: scene.appState as Partial<AppState>,
    files: scene.files as unknown as BinaryFiles,
    scrollToContent,
  };
}

export default function CanvasInner() {
  const apiRef = useRef<ExcalidrawImperativeAPI | null>(null);
  const sceneSaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latestScene = useRef<StoredScene>(EMPTY_SCENE);
  const activeIdRef = useRef<string | null>(null);
  const dirtyRef = useRef(false);
  // Track the last-seen content/appState so we can tell a real edit apart from
  // a pure viewport change (scroll/zoom/pan), and only reorder on real edits.
  const lastContentSig = useRef("");
  const lastAppSig = useRef("");
  const pendingContentChange = useRef(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [excalidrawAPI, setExcalidrawAPI] =
    useState<ExcalidrawImperativeAPI | null>(null);
  const [user, setUser] = useState<CurrentUser | null>(null);
  const [boards, setBoards] = useState<BoardMeta[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [boardKey, setBoardKey] = useState(0);
  const [initialData, setInitialData] =
    useState<ExcalidrawInitialDataState | null>(null);
  const [theme, setTheme] = useState<Theme>("light");
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [modal, setModal] = useState<ModalRequest | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [syncState, setSyncState] = useState<SyncState>("idle");

  const showAlert = useCallback(
    (message: string, opts?: { title?: string }) =>
      new Promise<void>((resolve) => {
        setModal({ kind: "alert", title: opts?.title, message, resolve });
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

  const closeModal = useCallback((result: boolean) => {
    setModal((current) => {
      if (!current) return null;
      if (current.kind === "alert") (current.resolve as () => void)();
      else (current.resolve as (ok: boolean) => void)(result);
      return null;
    });
  }, []);

  const goToLogin = useCallback(() => {
    window.location.assign("/login");
  }, []);

  // Library persistence + community-library install flow (browser-local).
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

  const applyScene = useCallback((scene: StoredScene) => {
    latestScene.current = scene;
    dirtyRef.current = false;
    pendingContentChange.current = false;
    // Seed the signatures so the post-load onChange (which includes the
    // scrollToContent viewport shift) is recognized as "no real change".
    lastContentSig.current = contentSignature(
      scene.elements as unknown as OrderedExcalidrawElement[],
      scene.files
    );
    lastAppSig.current = appStateSignature(scene.appState as Partial<AppState>);
    const storedTheme = (scene.appState as Partial<AppState>)?.theme;
    if (storedTheme === "light" || storedTheme === "dark") {
      setTheme(storedTheme);
    }
    setInitialData(sceneToInitialData(scene));
    setBoardKey((k) => k + 1);
  }, []);

  // ─── Initial load: who am I, migrate, list boards, open one ──────────────
  // `didInit` makes this run exactly once even under React StrictMode's
  // double-invoked effects, so we never import or create boards twice.
  const didInit = useRef(false);
  useEffect(() => {
    if (didInit.current) return;
    didInit.current = true;

    (async () => {
      try {
        const me = await fetchMe();
        setUser(me);

        // Migration is best-effort: if it fails we still show existing boards.
        try {
          await migrateLocalBoardsIfNeeded(me.id);
        } catch (migErr) {
          console.error("Board migration failed (will retry next load)", migErr);
        }

        let list = await listBoards();
        if (list.length === 0) {
          const created = await apiCreateBoard("Board 1");
          list = [created];
        }

        const pref = localStorage.getItem(activePrefKey(me.id));
        const openId =
          pref && list.some((b) => b.id === pref) ? pref : list[0].id;

        const { scene } = await getBoard(openId);

        setBoards(list);
        setActiveId(openId);
        activeIdRef.current = openId;
        applyScene(scene);
      } catch (err) {
        if (err instanceof UnauthorizedError) {
          goToLogin();
          return;
        }
        console.error(err);
        setLoadError(
          "Couldn't load your boards. Check your connection and refresh."
        );
      }
    })();

    return () => {
      if (sceneSaveTimer.current) clearTimeout(sceneSaveTimer.current);
    };
  }, [applyScene, goToLogin]);

  // Persist the active-board preference for this browser.
  useEffect(() => {
    if (user && activeId) {
      localStorage.setItem(activePrefKey(user.id), activeId);
    }
  }, [user, activeId]);

  const touchBoardTimestamp = useCallback((boardId: string) => {
    setBoards((prev) =>
      prev.map((b) =>
        b.id === boardId ? { ...b, updatedAt: Date.now() } : b
      )
    );
  }, []);

  const flushScene = useCallback(
    async (boardId: string, scene: StoredScene) => {
      if (sceneSaveTimer.current) {
        clearTimeout(sceneSaveTimer.current);
        sceneSaveTimer.current = null;
      }
      if (!dirtyRef.current) return;
      dirtyRef.current = false;
      const reorder = pendingContentChange.current;
      pendingContentChange.current = false;
      setSyncState("saving");
      try {
        await updateBoard(boardId, { scene });
        // Only move the board to the top of the sidebar for real content edits,
        // not for theme/background tweaks.
        if (reorder) touchBoardTimestamp(boardId);
        setSyncState("saved");
      } catch (err) {
        if (err instanceof UnauthorizedError) return goToLogin();
        console.error(err);
        dirtyRef.current = true; // let a later change retry
        setSyncState("error");
      }
    },
    [touchBoardTimestamp, goToLogin]
  );

  const handleChange = useCallback(
    (
      elements: readonly OrderedExcalidrawElement[],
      appState: AppState,
      files: BinaryFiles
    ) => {
      const id = activeIdRef.current;
      if (!id) return;

      const contentSig = contentSignature(elements, files);
      const appSig = appStateSignature(appState);
      const contentChanged = contentSig !== lastContentSig.current;
      const appChanged = appSig !== lastAppSig.current;

      // Pure viewport change (scroll/zoom/pan) — keep the latest viewport in
      // memory but don't save or reorder the board.
      if (!contentChanged && !appChanged) {
        latestScene.current = {
          ...latestScene.current,
          appState: {
            ...latestScene.current.appState,
            zoom: appState.zoom,
            scrollX: appState.scrollX,
            scrollY: appState.scrollY,
          },
        };
        return;
      }

      lastContentSig.current = contentSig;
      lastAppSig.current = appSig;
      if (contentChanged) pendingContentChange.current = true;

      latestScene.current = {
        elements: elements as unknown as unknown[],
        appState: {
          viewBackgroundColor: appState.viewBackgroundColor,
          theme: appState.theme,
          gridSize: appState.gridSize,
          zoom: appState.zoom,
          scrollX: appState.scrollX,
          scrollY: appState.scrollY,
        },
        files: files as unknown as Record<string, unknown>,
      };
      dirtyRef.current = true;
      if (sceneSaveTimer.current) clearTimeout(sceneSaveTimer.current);
      sceneSaveTimer.current = setTimeout(() => {
        flushScene(id, latestScene.current);
      }, SAVE_DEBOUNCE_MS);
    },
    [flushScene]
  );

  // Best-effort save when the tab is hidden/closed (keepalive request).
  useEffect(() => {
    const onHide = () => {
      const id = activeIdRef.current;
      if (!id || !dirtyRef.current) return;
      dirtyRef.current = false;
      if (sceneSaveTimer.current) clearTimeout(sceneSaveTimer.current);
      updateBoard(id, { scene: latestScene.current }, { keepalive: true }).catch(
        () => {}
      );
    };
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") onHide();
    });
    window.addEventListener("pagehide", onHide);
    return () => {
      window.removeEventListener("pagehide", onHide);
    };
  }, []);

  // ─── Board operations ────────────────────────────────────────────────────

  const switchBoard = useCallback(
    async (id: string) => {
      if (!activeId || id === activeId) return;
      await flushScene(activeId, latestScene.current);
      try {
        const { scene } = await getBoard(id);
        setActiveId(id);
        activeIdRef.current = id;
        applyScene(scene);
      } catch (err) {
        if (err instanceof UnauthorizedError) return goToLogin();
        console.error(err);
        await showAlert("Couldn't open that board. Please try again.", {
          title: "Load failed",
        });
      }
    },
    [activeId, flushScene, applyScene, goToLogin, showAlert]
  );

  const createBoard = useCallback(async () => {
    if (activeId) await flushScene(activeId, latestScene.current);
    try {
      const name = `Board ${boards.length + 1}`;
      const created = await apiCreateBoard(name);
      setBoards((prev) => [created, ...prev]);
      setActiveId(created.id);
      activeIdRef.current = created.id;
      applyScene(EMPTY_SCENE);
    } catch (err) {
      if (err instanceof UnauthorizedError) return goToLogin();
      console.error(err);
      await showAlert("Couldn't create a board. Please try again.", {
        title: "Create failed",
      });
    }
  }, [activeId, boards.length, flushScene, applyScene, goToLogin, showAlert]);

  const duplicateBoard = useCallback(
    async (id: string) => {
      const source = boards.find((b) => b.id === id);
      if (!source) return;
      try {
        // Capture in-flight edits if duplicating the active board.
        const scene =
          id === activeId ? latestScene.current : (await getBoard(id)).scene;
        const created = await apiCreateBoard(`${source.name} copy`, scene);
        setBoards((prev) => [created, ...prev]);
      } catch (err) {
        if (err instanceof UnauthorizedError) return goToLogin();
        console.error(err);
        await showAlert("Couldn't duplicate that board. Please try again.", {
          title: "Duplicate failed",
        });
      }
    },
    [boards, activeId, goToLogin, showAlert]
  );

  const deleteBoard = useCallback(
    async (id: string) => {
      if (boards.length === 1) {
        await showAlert(
          "This is your only board — create another before deleting it.",
          { title: "Last board" }
        );
        return;
      }
      const target = boards.find((b) => b.id === id);
      if (!target) return;
      const ok = await showConfirm(
        `Delete "${target.name}"? Its drawings will be lost.`,
        { title: "Delete board?", confirmLabel: "Delete", destructive: true }
      );
      if (!ok) return;

      try {
        await apiDeleteBoard(id);
      } catch (err) {
        if (err instanceof UnauthorizedError) return goToLogin();
        console.error(err);
        await showAlert("Couldn't delete that board. Please try again.", {
          title: "Delete failed",
        });
        return;
      }

      const remaining = boards.filter((b) => b.id !== id);
      setBoards(remaining);

      if (id === activeId) {
        const nextId = remaining[0].id;
        try {
          const { scene } = await getBoard(nextId);
          setActiveId(nextId);
          activeIdRef.current = nextId;
          applyScene(scene);
        } catch (err) {
          if (err instanceof UnauthorizedError) return goToLogin();
          console.error(err);
        }
      }
    },
    [boards, activeId, showAlert, showConfirm, applyScene, goToLogin]
  );

  const startRename = useCallback((board: BoardMeta) => {
    setRenamingId(board.id);
    setRenameDraft(board.name);
  }, []);

  const commitRename = useCallback(async () => {
    if (!renamingId) return;
    const trimmed = renameDraft.trim();
    const id = renamingId;
    setRenamingId(null);
    if (!trimmed) return;
    const previous = boards.find((b) => b.id === id)?.name;
    if (trimmed === previous) return;

    setBoards((prev) =>
      prev.map((b) => (b.id === id ? { ...b, name: trimmed } : b))
    );
    try {
      await updateBoard(id, { name: trimmed });
    } catch (err) {
      if (err instanceof UnauthorizedError) return goToLogin();
      console.error(err);
      // Revert on failure.
      if (previous !== undefined) {
        setBoards((prev) =>
          prev.map((b) => (b.id === id ? { ...b, name: previous } : b))
        );
      }
    }
  }, [renamingId, renameDraft, boards, goToLogin]);

  const handleLogout = useCallback(async () => {
    if (activeId) await flushScene(activeId, latestScene.current);
    await apiLogout();
    goToLogin();
  }, [activeId, flushScene, goToLogin]);

  // ─── Toolbar actions ─────────────────────────────────────────────────────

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
    const name = currentBoardName(boards, activeId) || "canvas";
    downloadBlob(blob, `${name}-${Date.now()}.png`);
  }, [theme, boards, activeId, showAlert]);

  const exportJSON = useCallback(() => {
    const api = apiRef.current;
    if (!api) return;
    const json = serializeAsJSON(
      api.getSceneElements(),
      api.getAppState(),
      api.getFiles(),
      "local"
    );
    const name = currentBoardName(boards, activeId) || "canvas";
    downloadBlob(
      new Blob([json], { type: "application/vnd.excalidraw+json" }),
      `${name}-${Date.now()}.excalidraw`
    );
  }, [boards, activeId]);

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
        api.updateScene({ elements: data.elements, appState: data.appState });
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
      { title: "Clear board?", confirmLabel: "Clear", destructive: true }
    );
    if (!ok) return;
    const api = apiRef.current;
    if (!api || !activeId) return;
    api.resetScene();
    latestScene.current = EMPTY_SCENE;
    lastContentSig.current = contentSignature([], {});
    dirtyRef.current = true;
    pendingContentChange.current = true; // clearing is a real edit
    await flushScene(activeId, EMPTY_SCENE);
  }, [activeId, flushScene, showConfirm]);

  const toggleTheme = useCallback(() => {
    setTheme((t) => (t === "light" ? "dark" : "light"));
  }, []);

  const sortedBoards = useMemo(
    () => [...boards].sort((a, b) => b.updatedAt - a.updatedAt),
    [boards]
  );

  // Sync our `dark` class onto <html> so Tailwind's class-based dark variant
  // fires on all our chrome (Excalidraw drives its own theme via the prop).
  useEffect(() => {
    const root = document.documentElement;
    if (theme === "dark") root.classList.add("dark");
    else root.classList.remove("dark");
  }, [theme]);

  const ready = activeId !== null && initialData !== null;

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

  if (loadError) {
    return (
      <div className="flex h-full w-full items-center justify-center p-6 text-center text-sm text-slate-600 dark:text-slate-300">
        <div>
          <p>{loadError}</p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="mt-3 inline-flex items-center justify-center rounded-lg bg-accent-600 px-3.5 py-2 text-[13px] font-medium text-white hover:bg-accent-500"
          >
            Retry
          </button>
        </div>
      </div>
    );
  }

  if (!ready) {
    return (
      <div className="flex h-full w-full items-center justify-center text-sm text-gray-500">
        Loading your boards…
      </div>
    );
  }

  return (
    <main className="relative flex h-full w-full text-slate-900 dark:text-slate-100">
      {/* ─── Sidebar ─────────────────────────────────────────────────────── */}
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
              const active = activeId === b.id;
              const isRenaming = renamingId === b.id;
              return (
                <li
                  key={b.id}
                  className="group relative my-0.5"
                  onDoubleClick={() => !isRenaming && startRename(b)}
                >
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
                    <div className="absolute right-1.5 top-1/2 hidden -translate-y-1/2 items-center gap-0.5 rounded-md bg-white/95 p-0.5 shadow-sm backdrop-blur group-hover:flex dark:bg-slate-900/95">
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

          <footer className="border-t border-slate-200/70 px-4 py-3 dark:border-slate-800/60">
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="truncate text-[12px] font-medium text-slate-700 dark:text-slate-200">
                  {user?.name ?? user?.email ?? "Account"}
                </p>
                <p className="inline-flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-500">
                  <SyncDot state={syncState} />
                  {syncLabel(syncState, sortedBoards.length)}
                </p>
              </div>
              <button
                type="button"
                onClick={handleLogout}
                title="Sign out"
                aria-label="Sign out"
                className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-white"
              >
                <Icon className="h-4 w-4">
                  <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
                  <path d="M16 17l5-5-5-5M21 12H9" />
                </Icon>
              </button>
            </div>
          </footer>
        </div>
      </aside>

      {/* ─── Canvas area ─────────────────────────────────────────────────── */}
      <div className="relative h-full flex-1">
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

        <div className="pointer-events-none absolute inset-x-0 bottom-5 z-10 flex justify-center">
          <div className="pointer-events-auto canvas-chrome-fade flex items-center gap-0.5 rounded-2xl border border-slate-200/70 bg-white/85 p-1.5 shadow-[0_12px_32px_-12px_rgba(15,23,42,0.25)] backdrop-blur-xl dark:border-slate-800/60 dark:bg-slate-900/85">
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
        </div>
      </div>

      {modal && <Modal request={modal} onClose={closeModal} />}
    </main>
  );
}

function SyncDot({ state }: { state: SyncState }) {
  const color =
    state === "error"
      ? "bg-rose-500"
      : state === "saving"
        ? "bg-amber-500"
        : "bg-emerald-500";
  return <span className={`inline-block h-1.5 w-1.5 rounded-full ${color}`} />;
}

function syncLabel(state: SyncState, count: number): string {
  if (state === "saving") return "Saving…";
  if (state === "error") return "Save failed — retrying";
  if (state === "saved") return "All changes saved";
  return `${count} board${count === 1 ? "" : "s"} · synced`;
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

  useEffect(() => {
    const target =
      request.kind === "confirm" && request.destructive
        ? cancelRef.current
        : primaryRef.current;
    target?.focus();
  }, [request]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose(false);
      } else if (e.key === "Enter") {
        const isButton =
          document.activeElement?.tagName === "BUTTON" &&
          (document.activeElement as HTMLElement).closest("[data-modal-card]");
        if (isButton) return;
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

function currentBoardName(
  boards: BoardMeta[],
  activeId: string | null
): string | null {
  if (!activeId) return null;
  return boards.find((b) => b.id === activeId)?.name ?? null;
}
