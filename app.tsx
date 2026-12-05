import { useEffect, useId, useMemo, useState, type FormEvent, type ReactElement } from "react";
import {
  definePluginApp,
  experimental_ProviderIcon as ProviderIcon,
  experimental_ThreadActionsContextMenu as ThreadContextMenu,
  experimental_ThreadActionsMenu as ThreadMenu,
  experimental_ThreadStatusGlyph as ThreadStatus,
  experimental_THREAD_ACTION_GROUPS,
  experimental_useProviders,
  experimental_useSidebarThreads,
  ThreadTitle,
  useBbNavigate,
  useRpc,
  useSdk,
  type PluginSidebarSection,
  type PluginSidebarThread,
  type PluginThreadActionsInlineItem,
  type PluginThreadListProps,
} from "@get-bb/plugin-sdk/app";
import type { contract } from "./server";
import "./folders.css";

type Glyph = "folder" | "chevron" | "plus" | "compose" | "more" | "archive" | "monitor" | "chat" | "up";
const glyphPaths: Record<Glyph, string> = {
  folder: "M2 5a1 1 0 0 1 1-1h4l2 2h8a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1Z",
  chevron: "m8 5 5 5-5 5",
  plus: "M10 4v12M4 10h12",
  compose: "M9 4H4v12h12v-5M9 11l1-3 5-5 2 2-5 5Z",
  more: "M4 10h.1m5.9 0h.1m5.9 0h.1",
  archive: "M3 3h14v4H3Zm1 4v9h12V7M8 10h4",
  monitor: "M2 3h16v11H2Zm8 11v3m-4 0h8",
  chat: "M17 9a6 6 0 0 1-6 6H8l-4 2v-4a6 6 0 0 1 4-10h3a6 6 0 0 1 6 6Z",
  up: "M10 16V4m-5 5 5-5 5 5",
};

function Icon({ name }: { name: Glyph }) {
  return <svg aria-hidden="true" viewBox="0 0 20 20" fill="none" stroke="currentColor"
    strokeWidth={name === "more" ? 2.4 : 1.5} strokeLinecap="round" strokeLinejoin="round">
    <path d={glyphPaths[name]} />
  </svg>;
}

type Folder = {
  key: string;
  name: string;
  sectionId: string | null;
  /** Set when the folder is a BB project backed by a directory on disk. */
  projectId: string | null;
  path?: string;
  threads: PluginSidebarThread[];
  hostId?: string;
  hostName: string;
};

type Machine = { id: string; name: string };

/** A directory-backed folder: a standard BB project with one local source. */
type DiskFolder = { projectId: string; name: string; hostId: string; path: string };

type Editor =
  | { kind: "section"; id: string; name: string; hostId: string }
  | { kind: "project"; id: string; name: string; path: string }
  | { kind: "create"; mode: "new" | "open"; name: string; hostId: string; directory: string | null };

const unfiledKey = (projectId: string, hostId: string | null) => JSON.stringify([projectId, hostId]);

function joinPath(directory: string, name: string) {
  const separator = directory.includes("\\") && !directory.includes("/") ? "\\" : "/";
  return directory.endsWith(separator) ? directory + name : directory + separator + name;
}

function baseName(path: string) {
  return path.split(/[\\/]+/).filter(Boolean).pop() ?? path;
}

function invalidFolderName(name: string) {
  return name === "." || name === ".." || /[\\/]/.test(name);
}

function organize(
  threads: readonly PluginSidebarThread[],
  sections: readonly PluginSidebarSection[],
  archived: boolean,
  projects: ReadonlyMap<string, string>,
  folderHosts: Readonly<Record<string, string>>,
  machineNames: ReadonlyMap<string, string>,
  diskFolders: readonly DiskFolder[],
) {
  const folders = new Map<string, Folder>();
  if (!archived) {
    for (const section of sections) {
      folders.set(section.id, {
        key: section.id, name: section.name, sectionId: section.id, projectId: null, threads: [], hostName: "",
      });
    }
    // Directory folders show even before they hold a thread.
    for (const disk of diskFolders) {
      if (!projects.has(disk.projectId)) continue;
      const key = unfiledKey(disk.projectId, disk.hostId);
      folders.set(key, {
        key, name: projects.get(disk.projectId) ?? disk.name, sectionId: null, projectId: disk.projectId,
        path: disk.path, threads: [], hostId: disk.hostId, hostName: "",
      });
    }
  }
  const diskByKey = new Map(diskFolders.map((disk) => [unfiledKey(disk.projectId, disk.hostId), disk]));
  const sectionNames = new Map(sections.map((section) => [section.id, section.name]));
  const visibleThreads = threads.filter((thread) => !thread.isHidden && thread.isArchived === archived);
  const folderByThread = new Map<string, string>();

  // Forks (sourceThreadId) and spawned children (parentThreadId) nest under
  // the thread they came from while that thread is visible in this list.
  const visibleById = new Map(visibleThreads.map((thread) => [thread.id, thread]));
  const parentById = new Map<string, string>();
  const childrenOf = new Map<string, PluginSidebarThread[]>();
  for (const thread of visibleThreads) {
    const parentId = parentOf(thread);
    if (!parentId || !visibleById.has(parentId) || createsCycle(thread.id, parentId, visibleById)) continue;
    parentById.set(thread.id, parentId);
    const siblings = childrenOf.get(parentId);
    if (siblings) siblings.push(thread);
    else childrenOf.set(parentId, [thread]);
  }
  for (const children of childrenOf.values()) children.sort(compareThreads);

  for (const thread of visibleThreads) {
    if (parentById.has(thread.id)) continue;
    const sectionId = thread.sectionId;
    const sectionName = sectionId ? sectionNames.get(sectionId) : undefined;
    const key = sectionName && sectionId
      ? sectionId
      : unfiledKey(thread.projectId, thread.host?.id ?? null);
    let folder = folders.get(key);
    if (!folder) {
      const disk = sectionName ? undefined : diskByKey.get(key);
      folder = {
        key, name: sectionName ?? projects.get(thread.projectId) ?? "Треды",
        sectionId: sectionName ? sectionId : null, projectId: disk?.projectId ?? null, path: disk?.path,
        threads: [], hostName: "",
      };
      folders.set(key, folder);
    }
    folder.threads.push(thread);
    folderByThread.set(thread.id, key);
  }

  for (const folder of folders.values()) {
    const chosenHost = folder.sectionId ? folderHosts[folder.sectionId] : folder.projectId ? folder.hostId : undefined;
    if (chosenHost) {
      folder.hostId = chosenHost;
      folder.hostName = machineNames.get(chosenHost)
        ?? folder.threads.find((thread) => thread.host?.id === chosenHost)?.host?.name
        ?? "Неизвестный сервер";
    } else {
      const hosts = new Map(folder.threads.map((thread) => [thread.host?.id, thread.host?.name ?? "Без компьютера"]));
      if (hosts.size === 1) folder.hostId = hosts.keys().next().value;
      folder.hostName = [...hosts.values()].join(", ");
    }
    folder.threads.sort(compareThreads);
  }

  // Descendants belong to their root's folder, so opening one expands it.
  for (const thread of visibleThreads) {
    let rootId = thread.id;
    while (parentById.has(rootId)) rootId = parentById.get(rootId)!;
    const key = folderByThread.get(rootId);
    if (key) folderByThread.set(thread.id, key);
  }
  return { folders: [...folders.values()], folderByThread, childrenOf, parentById };
}

function parentOf(thread: PluginSidebarThread): string | null {
  return thread.parentThreadId ?? thread.sourceThreadId ?? null;
}

function createsCycle(id: string, parentId: string, byId: ReadonlyMap<string, PluginSidebarThread>) {
  const seen = new Set([id]);
  for (let current: string | null = parentId; current; ) {
    if (seen.has(current)) return true;
    seen.add(current);
    const next = byId.get(current);
    current = next ? parentOf(next) : null;
  }
  return false;
}

function compareThreads(left: PluginSidebarThread, right: PluginSidebarThread) {
  if (left.isPinned !== right.isPinned) return left.isPinned ? -1 : 1;
  if (left.isPinned && right.isPinned) {
    if (left.pinSortKey !== right.pinSortKey) {
      if (left.pinSortKey === null) return 1;
      if (right.pinSortKey === null) return -1;
      return left.pinSortKey < right.pinSortKey ? -1 : 1;
    }
    return (right.pinnedAt ?? 0) - (left.pinnedAt ?? 0);
  }
  return right.updatedAt - left.updatedAt;
}

function countDescendants(id: string, childrenOf: ReadonlyMap<string, PluginSidebarThread[]>): number {
  return (childrenOf.get(id) ?? []).reduce((sum, child) => sum + 1 + countDescendants(child.id, childrenOf), 0);
}

const threadKey = (id: string) => `thread:${id}`;

const storageKey = "bb.thread-folders.collapsed";
function readCollapsed(): Set<string> {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(storageKey) ?? "[]");
    if (Array.isArray(value)) return new Set(value.filter((key) => typeof key === "string"));
  } catch {
    // The sidebar works when the browser blocks local storage.
  }
  return new Set();
}

const lastDirectoryKey = "bb.thread-folders.last-directory";
function readLastDirectories(): Record<string, string> {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(lastDirectoryKey) ?? "{}");
    if (value && typeof value === "object" && !Array.isArray(value)) {
      return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
    }
  } catch {
    // Start from the server's home directory when nothing is remembered.
  }
  return {};
}
function rememberDirectory(hostId: string, directory: string) {
  try {
    localStorage.setItem(lastDirectoryKey, JSON.stringify({ ...readLastDirectories(), [hostId]: directory }));
  } catch {
    // Remembering the location is a convenience only.
  }
}

type Listing = { directory: string; parent: string | null; entries: { name: string; path: string }[] };

/** Browses directories on a server; `directory` is the one currently shown. */
function DirectoryPicker({ hostId, directory, disabled, onChange }: {
  hostId: string;
  directory: string | null;
  disabled: boolean;
  onChange: (directory: string | null) => void;
}) {
  const sdk = useSdk();
  const [listing, setListing] = useState<Listing | null>(null);
  const [failed, setFailed] = useState(false);
  const [showHidden, setShowHidden] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    setFailed(false);
    sdk.hosts.directory({ hostId, path: directory ?? undefined, signal: controller.signal })
      .then((result) => {
        const entries = result.entries
          .filter((entry) => entry.kind === "directory")
          .map(({ name, path }) => ({ name, path }))
          .sort((left, right) => left.name.localeCompare(right.name));
        setListing({ directory: result.directory, parent: result.parent, entries });
        // Report the resolved path so the form uses it (null means home).
        if (result.directory !== directory) onChange(result.directory);
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        // A remembered folder may be gone; fall back to the home directory once.
        if (directory !== null) onChange(null);
        else setFailed(true);
      });
    return () => controller.abort();
    // The SDK client and callback may be new objects on each render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hostId, directory]);

  const shown = listing?.entries.filter((entry) => showHidden || !entry.name.startsWith(".")) ?? [];
  return (
    <div className="tf-picker">
      <div className="tf-picker-path">
        <button type="button" className="tf-icon" title="Вверх" aria-label="На уровень вверх"
          disabled={disabled || !listing?.parent} onClick={() => listing?.parent && onChange(listing.parent)}>
          <Icon name="up" />
        </button>
        <span title={listing?.directory ?? directory ?? ""}>{listing?.directory ?? directory ?? "…"}</span>
      </div>
      <div className="tf-picker-list" role="listbox" aria-label="Папки на сервере">
        {failed && <p className="tf-message" role="alert">Не удалось открыть эту папку.</p>}
        {!failed && !listing && <p className="tf-message">Загрузка…</p>}
        {!failed && listing && !shown.length && <p className="tf-message">Вложенных папок нет</p>}
        {!failed && shown.map((entry) => (
          <button key={entry.path} type="button" role="option" aria-selected={false} disabled={disabled}
            title={entry.path} onClick={() => onChange(entry.path)}>
            <span className="tf-folder-icon"><Icon name="folder" /></span>
            <span className="tf-name">{entry.name}</span>
          </button>
        ))}
      </div>
      <label className="tf-check">
        <input type="checkbox" checked={showHidden} onChange={(event) => setShowHidden(event.target.checked)} />
        Скрытые папки
      </label>
    </div>
  );
}

const activeOnly = ["active"] as const;
const archivedOnly = ["archived"] as const;

function FolderList({ activeThreadId, activeProjectId, onNavigate }: PluginThreadListProps) {
  const listId = useId();
  const [showArchived, setShowArchived] = useState(false);
  const { threads, sections, projects, status, experimental_archived: archive } =
    experimental_useSidebarThreads({ experimental_lifecycles: showArchived ? archivedOnly : activeOnly });
  const { providers } = experimental_useProviders();
  const sdk = useSdk();
  const rpc = useRpc<typeof contract>();
  const navigate = useBbNavigate();
  const [machines, setMachines] = useState<Machine[]>([]);
  const [localHostId, setLocalHostId] = useState<string | null>(null);
  const [folderHosts, setFolderHosts] = useState<Record<string, string>>({});
  const [collapsed, setCollapsed] = useState(readCollapsed);
  const [editing, setEditing] = useState<Editor | null>(null);
  const [diskFolders, setDiskFolders] = useState<DiskFolder[]>([]);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [folderOrder, setFolderOrder] = useState<string[]>([]);
  const [dragKey, setDragKey] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<{ key: string; place: "before" | "after" } | null>(null);

  const machineNames = useMemo(() => new Map(machines.map(({ id, name }) => [id, name])), [machines]);
  const { folders, folderByThread, childrenOf, parentById } = useMemo(() => {
    const organized = organize(
      threads, sections, showArchived,
      new Map(projects.map((project) => [project.id, project.isPersonal ? "Личные" : project.name])),
      folderHosts, machineNames, diskFolders,
    );
    // Saved order first; folders it does not know keep their natural order at the end.
    const rank = new Map(folderOrder.map((key, index) => [key, index]));
    const position = (folder: Folder) => rank.get(folder.key) ?? Number.POSITIVE_INFINITY;
    organized.folders.sort((left, right) => position(left) - position(right));
    return organized;
  }, [threads, sections, projects, showArchived, folderHosts, machineNames, diskFolders, folderOrder]);
  const canDrag = !showArchived && !saving && !editing && folders.length > 1;

  function endDrag() {
    setDragKey(null);
    setDropTarget(null);
  }

  function dropFolder(targetKey: string, place: "before" | "after") {
    const movedKey = dragKey;
    endDrag();
    if (!movedKey || movedKey === targetKey) return;
    const visible = folders.map(({ key }) => key).filter((key) => key !== movedKey);
    const targetIndex = visible.indexOf(targetKey);
    if (targetIndex === -1) return;
    visible.splice(place === "before" ? targetIndex : targetIndex + 1, 0, movedKey);
    // Folders hidden right now (for example, only archived) keep their relative order after these.
    const shown = new Set(visible);
    const next = [...visible, ...folderOrder.filter((key) => !shown.has(key))];
    if (next.join("\n") === folderOrder.join("\n")) return;
    const previous = folderOrder;
    setFolderOrder(next);
    setError("");
    rpc.call("folderOrder.set", { order: next }).catch(() => {
      setFolderOrder(previous);
      setError("Не удалось сохранить порядок папок.");
    });
  }

  const projectIds = projects.map(({ id }) => id).join(",");
  async function loadDiskFolders() {
    const list = await sdk.projects.list();
    setDiskFolders(list.flatMap((project) => {
      if (project.kind !== "standard") return [];
      const source = project.sources.find((item) => item.isDefault) ?? project.sources[0];
      return source ? [{ projectId: project.id, name: project.name, hostId: source.hostId, path: source.path }] : [];
    }));
  }
  useEffect(() => {
    void loadDiskFolders().catch(() => undefined);
    // Reload when projects appear or disappear; the SDK client may change identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectIds]);
  const activeFolder = activeThreadId ? folderByThread.get(activeThreadId) : undefined;

  useEffect(() => {
    // Reveal the open thread: expand its folder and every thread above it.
    const keys: string[] = activeFolder ? [activeFolder] : [];
    for (let id = activeThreadId ? parentById.get(activeThreadId) : undefined; id; id = parentById.get(id)) {
      keys.push(threadKey(id));
    }
    if (!keys.length) return;
    setCollapsed((previous) => {
      if (!keys.some((key) => previous.has(key))) return previous;
      const next = new Set(previous);
      for (const key of keys) next.delete(key);
      return next;
    });
  }, [activeFolder, activeThreadId, parentById]);

  useEffect(() => {
    let cancelled = false;
    void Promise.allSettled([
      sdk.hosts.list(), sdk.system.config(), rpc.call("folderHosts.list", null), rpc.call("folderOrder.get", null),
    ])
      .then(([hostList, config, stored, order]) => {
        if (cancelled) return;
        const primary = config.status === "fulfilled" ? config.value.primaryHostId : null;
        if (hostList.status === "fulfilled") {
          const list = hostList.value
            .filter((host) => host.lifecycle.phase === "active")
            .map(({ id, name }) => ({ id, name }));
          // The local machine leads the list because it is the default choice.
          list.sort((left, right) => Number(right.id === primary) - Number(left.id === primary));
          setMachines(list);
        }
        setLocalHostId(primary);
        if (stored.status === "fulfilled") setFolderHosts(stored.value);
        if (order.status === "fulfilled") setFolderOrder(order.value);
      });
    return () => { cancelled = true; };
    // Load once per mount; the SDK and RPC clients may be new objects on each render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(storageKey, JSON.stringify([...collapsed]));
    } catch {
      // Keep the current collapse state even if it cannot be persisted.
    }
  }, [collapsed]);

  function toggle(key: string) {
    setCollapsed((previous) => {
      const next = new Set(previous);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function startCreate() {
    if (saving) return;
    setShowArchived(false);
    setError("");
    setConfirmingDelete(false);
    const hostId = localHostId ?? machines[0]?.id ?? "";
    setEditing({ kind: "create", mode: "new", name: "", hostId, directory: readLastDirectories()[hostId] ?? null });
  }

  function editFolder(folder: Folder) {
    if (saving) return;
    setShowArchived(false);
    setError("");
    setConfirmingDelete(false);
    if (folder.projectId) {
      setEditing({ kind: "project", id: folder.projectId, name: folder.name, path: folder.path ?? "" });
    } else if (folder.sectionId) {
      const hostId = folderHosts[folder.sectionId] ?? localHostId ?? machines[0]?.id ?? "";
      setEditing({ kind: "section", id: folder.sectionId, name: folder.name, hostId });
    }
  }

  async function createDiskFolder(editor: Extract<Editor, { kind: "create" }>) {
    const directory = editor.directory;
    if (!editor.hostId || !directory) throw new Error("Выберите сервер и папку.");
    if (editor.mode === "new") {
      const name = editor.name.trim();
      if (invalidFolderName(name)) throw new Error("Название не может содержать «/» или «\\».");
      const path = joinPath(directory, name);
      try {
        await sdk.files.mkdir({ hostId: editor.hostId, path, recursive: false });
      } catch {
        throw new Error(`Не удалось создать ${path}. Возможно, такая папка уже есть — откройте её через «Открыть».`);
      }
      rememberDirectory(editor.hostId, directory);
      await sdk.projects.create({ name, source: { type: "local_path", hostId: editor.hostId, path } });
      return;
    }
    const taken = diskFolders.find((disk) => disk.hostId === editor.hostId && disk.path === directory);
    if (taken) throw new Error(`Эта папка уже открыта как «${taken.name}».`);
    const parent = directory.replace(/[\\/]+[^\\/]+[\\/]*$/, "");
    if (parent && parent !== directory) rememberDirectory(editor.hostId, parent);
    await sdk.projects.create({
      name: editor.name.trim() || baseName(directory),
      source: { type: "local_path", hostId: editor.hostId, path: directory },
    });
  }

  async function saveFolder(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editing || saving) return;
    const name = editing.name.trim();
    if (!name && !(editing.kind === "create" && editing.mode === "open")) return;
    setSaving(true);
    setError("");
    try {
      if (editing.kind === "create") {
        await createDiskFolder(editing);
        await loadDiskFolders().catch(() => undefined);
      } else if (editing.kind === "project") {
        await sdk.projects.update({ projectId: editing.id, name });
      } else {
        const sectionId = (await sdk.threadSections.update({ id: editing.id, name })).id;
        if (editing.hostId && folderHosts[sectionId] !== editing.hostId) {
          setFolderHosts(await rpc.call("folderHosts.set", { sectionId, hostId: editing.hostId }));
        }
      }
      setEditing(null);
    } catch (cause) {
      setError(cause instanceof Error && editing.kind === "create" && cause.message
        ? cause.message
        : "Не удалось сохранить папку. Попробуйте ещё раз.");
    } finally {
      setSaving(false);
    }
  }

  async function deleteFolder() {
    if (!editing || editing.kind === "create" || saving) return;
    setSaving(true);
    setError("");
    try {
      if (editing.kind === "project") {
        // Removes the project and its threads from BB; the directory stays on disk.
        await sdk.projects.delete({ projectId: editing.id });
        await loadDiskFolders().catch(() => undefined);
      } else {
        const sectionId = editing.id;
        // Deleting a section keeps its threads; BB moves them out of the folder.
        await sdk.threadSections.delete({ id: sectionId });
        setCollapsed((previous) => {
          if (!previous.has(sectionId)) return previous;
          const next = new Set(previous);
          next.delete(sectionId);
          return next;
        });
        if (folderHosts[sectionId]) {
          void rpc.call("folderHosts.set", { sectionId, hostId: null }).then(setFolderHosts, () => undefined);
        }
      }
      setEditing(null);
      setConfirmingDelete(false);
    } catch {
      setError("Не удалось удалить папку. Попробуйте ещё раз.");
    } finally {
      setSaving(false);
    }
  }

  function closeForm() {
    setEditing(null);
    setConfirmingDelete(false);
    setError("");
  }

  function newThread(folder: Folder) {
    const projectId = folder.projectId
      ?? folder.threads.find((thread) => thread.id === activeThreadId)?.projectId
      ?? folder.threads[0]?.projectId ?? activeProjectId ?? undefined;
    navigate.toCompose({
      projectId,
      hostId: folder.hostId,
      focusPrompt: true,
      placement: { sectionId: folder.sectionId, pinned: false },
    });
    onNavigate();
  }

  function moveAction(thread: PluginSidebarThread): PluginThreadActionsInlineItem[] {
    if (thread.isArchived) return [];
    const destinations = [
      ...sections.map(({ id, name }) => ({ id, label: name })),
      { id: "unfiled", label: "По компьютеру" },
    ].filter(({ id }) => id !== (thread.sectionId ?? "unfiled"));
    if (!destinations.length) return [];
    return [{
      key: "thread-folders/move",
      group: experimental_THREAD_ACTION_GROUPS.organize,
      action: {
        label: "Переместить в папку",
        icon: "SectionMove",
        choices: { items: destinations },
        run: async ({ value }) => {
          if (!destinations.some(({ id }) => id === value)) return;
          setError("");
          try {
            await sdk.threads.update({ threadId: thread.id, sectionId: value === "unfiled" ? null : value });
          } catch {
            setError("Не удалось переместить тред.");
          }
        },
      },
    }];
  }

  function renderThread(thread: PluginSidebarThread): ReactElement {
    const provider = providers.find(({ id }) => id === thread.providerId);
    const actions = moveAction(thread);
    const environment = thread.environment;
    const actionTarget = {
      ...thread,
      environment: environment?.id ? { id: environment.id, path: environment.path } : null,
    };
    const children = childrenOf.get(thread.id) ?? [];
    const key = threadKey(thread.id);
    const isOpen = !collapsed.has(key);
    const isActive = thread.id === activeThreadId;
    const isFork = thread.originKind === "fork";
    const childrenId = `${listId}-children-${thread.id}`;
    return (
      <div key={thread.id} className="tf-branch">
        <div className="tf-thread" data-active={isActive} data-has-children={children.length > 0 || undefined}
          data-fork={isFork || undefined}>
          <ThreadContextMenu thread={actionTarget} inline={actions}>
            <a href={thread.href} data-sidebar-thread-shortcut-target="" data-sidebar-thread-id={thread.id}
              aria-current={isActive ? "page" : undefined} title={thread.displayTitle}
              onClick={(event) => {
                if (event.altKey || event.shiftKey) return;
                event.preventDefault();
                navigate.toThread(thread.id, { split: event.metaKey || event.ctrlKey });
                onNavigate();
              }}>
              <span className="tf-provider">
                {provider ? <ProviderIcon providerKind="agent" provider={provider} /> : <Icon name="chat" />}
              </span>
              <span className="tf-name"><ThreadTitle threadId={thread.id} /></span>
              {children.length > 0 && !isOpen && (
                <span className="tf-count" title="Вложенные треды">{countDescendants(thread.id, childrenOf)}</span>
              )}
              {thread.indicator !== "none" && (
                <span className="tf-status" aria-label={thread.indicatorLabel ?? undefined}><ThreadStatus indicator={thread.indicator} /></span>
              )}
            </a>
          </ThreadContextMenu>
          {children.length > 0 && (
            <button type="button" className="tf-twisty" aria-expanded={isOpen} aria-controls={childrenId}
              aria-label={isOpen ? `Свернуть вложенные треды «${thread.displayTitle}»` : `Развернуть вложенные треды «${thread.displayTitle}»`}
              onClick={() => toggle(key)}>
              <span className={isOpen ? "tf-chevron tf-open" : "tf-chevron"}><Icon name="chevron" /></span>
            </button>
          )}
          <ThreadMenu thread={actionTarget} inline={actions} side="right" align="start"
            trigger={(props) => <button {...props} type="button" className={["tf-icon tf-thread-menu", props.className].filter(Boolean).join(" ")} aria-label={`Действия с тредом «${thread.displayTitle}»`}><Icon name="more" /></button>} />
        </div>
        {children.length > 0 && (
          <div id={childrenId} className="tf-children" hidden={!isOpen}>
            {isOpen && children.map((child) => renderThread(child))}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="tf-sidebar">
      <div className="tf-heading">
        <span>{showArchived ? "Архив" : "Папки"}</span>
        <button type="button" className="tf-icon" aria-label={showArchived ? "Показать активные треды" : "Показать архив"}
          title={showArchived ? "Активные треды" : "Архив"} aria-pressed={showArchived} disabled={saving}
          onClick={() => { setShowArchived(!showArchived); closeForm(); }}>
          <Icon name="archive" />
        </button>
        <button type="button" className="tf-icon" title="Создать папку" aria-label="Создать папку"
          onClick={startCreate}>
          <Icon name="plus" />
        </button>
      </div>
      {editing && (
        <form className="tf-form" onSubmit={saveFolder} onKeyDown={(event) => {
          if (event.key === "Escape" && !saving) closeForm();
        }}>
          {editing.kind === "create" && (
            <div className="tf-tabs" role="tablist" aria-label="Способ добавления папки">
              {(["new", "open"] as const).map((mode) => (
                <button key={mode} type="button" role="tab" aria-selected={editing.mode === mode} disabled={saving}
                  onClick={() => { setError(""); setEditing({ ...editing, mode, name: "" }); }}>
                  {mode === "new" ? "Новая" : "Открыть"}
                </button>
              ))}
            </div>
          )}
          <input autoFocus value={editing.name} maxLength={80} aria-label="Название папки" disabled={saving}
            placeholder={editing.kind === "create" && editing.mode === "open"
              ? (editing.directory ? baseName(editing.directory) : "Название (по имени папки)")
              : "Название папки"}
            onChange={(event) => setEditing({ ...editing, name: event.target.value })} />
          {editing.kind !== "project" && machines.length > 0 && (
            <label className="tf-field">
              <span>Сервер</span>
              <select value={editing.hostId} disabled={saving} aria-label="Сервер папки"
                onChange={(event) => {
                  const hostId = event.target.value;
                  setEditing(editing.kind === "create"
                    ? { ...editing, hostId, directory: readLastDirectories()[hostId] ?? null }
                    : { ...editing, hostId });
                }}>
                {editing.hostId && !machineNames.has(editing.hostId) && (
                  <option value={editing.hostId}>Неизвестный сервер</option>
                )}
                {machines.map(({ id, name }) => (
                  <option key={id} value={id}>{id === localHostId ? `${name} (локальная машина)` : name}</option>
                ))}
              </select>
            </label>
          )}
          {editing.kind === "create" && editing.hostId && (
            <div className="tf-field">
              <span>{editing.mode === "new" ? "Где создать" : "Какую папку открыть"}</span>
              <DirectoryPicker hostId={editing.hostId} directory={editing.directory} disabled={saving}
                onChange={(directory) => setEditing((current) =>
                  current?.kind === "create" ? { ...current, directory } : current)} />
              {editing.mode === "open" && editing.directory && (
                <span className="tf-hint" title={editing.directory}>Будет открыта: {editing.directory}</span>
              )}
              {editing.mode === "new" && editing.directory && editing.name.trim() && (
                <span className="tf-hint" title={joinPath(editing.directory, editing.name.trim())}>
                  Будет создана: {joinPath(editing.directory, editing.name.trim())}
                </span>
              )}
            </div>
          )}
          {editing.kind === "project" && editing.path && (
            <span className="tf-hint" title={editing.path}>На диске: {editing.path}</span>
          )}
          {confirmingDelete && editing.kind !== "create" ? (
            <div className="tf-confirm" role="alertdialog" aria-label="Подтверждение удаления папки">
              {editing.kind === "project" ? (
                <p>
                  Убрать папку «{editing.name}» из bb? Все её треды
                  ({threads.filter((thread) => thread.projectId === editing.id).length}) будут удалены.
                  Файлы на диске останутся.
                </p>
              ) : (
                <p>Удалить папку «{sections.find(({ id }) => id === editing.id)?.name ?? editing.name}»? Треды из неё не удалятся.</p>
              )}
              <div className="tf-form-actions">
                <button type="button" disabled={saving} onClick={() => setConfirmingDelete(false)}>Отмена</button>
                <button type="button" className="tf-danger" autoFocus disabled={saving}
                  onClick={() => void deleteFolder()}>Удалить</button>
              </div>
            </div>
          ) : (
            <div className="tf-form-actions">
              {editing.kind !== "create" && (
                <button type="button" className="tf-danger-ghost" disabled={saving}
                  onClick={() => setConfirmingDelete(true)}>Удалить</button>
              )}
              <button type="button" disabled={saving} onClick={closeForm}>Отмена</button>
              <button type="submit" disabled={saving || (editing.kind === "create"
                ? !editing.directory || (editing.mode === "new" && !editing.name.trim())
                : !editing.name.trim())}>
                {editing.kind === "create" ? (editing.mode === "new" ? "Создать" : "Открыть") : "Сохранить"}
              </button>
            </div>
          )}
        </form>
      )}
      {error && <p className="tf-message" role="alert">{error}</p>}
      {status === "loading" && !folders.length && <p className="tf-message">Загрузка…</p>}
      {(status === "error" || archive?.status === "error") && <p className="tf-message" role="alert">Треды недоступны.</p>}
      {status === "ready" && !folders.length && !editing && <p className="tf-message">{showArchived ? "Архив пуст" : "Нет тредов"}</p>}
      {folders.map((folder, index) => {
        const disclosureId = `${listId}-folder-${index}`;
        const isOpen = !collapsed.has(folder.key);
        return (
          <section key={folder.key} className="tf-folder"
            data-dragging={dragKey === folder.key || undefined}
            data-drop={dropTarget?.key === folder.key ? dropTarget.place : undefined}
            onDragOver={(event) => {
              if (!dragKey) return;
              event.preventDefault();
              event.dataTransfer.dropEffect = "move";
              const line = event.currentTarget.querySelector(".tf-folder-line") ?? event.currentTarget;
              const rect = line.getBoundingClientRect();
              // The upper half of the folder's own row drops above it; anything lower drops below.
              const place = event.clientY < rect.top + rect.height / 2 ? "before" : "after";
              if (dropTarget?.key !== folder.key || dropTarget.place !== place) setDropTarget({ key: folder.key, place });
            }}
            onDrop={(event) => {
              if (!dragKey) return;
              event.preventDefault();
              dropFolder(folder.key, dropTarget?.key === folder.key ? dropTarget.place : "after");
            }}>
            <div className="tf-folder-line" draggable={canDrag}
              title={canDrag ? "Перетащите, чтобы изменить порядок" : undefined}
              onDragStart={(event) => {
                if (!canDrag) return;
                event.dataTransfer.effectAllowed = "move";
                event.dataTransfer.setData("text/plain", folder.name);
                setDragKey(folder.key);
              }}
              onDragEnd={endDrag}>
              <button type="button" className="tf-toggle" aria-expanded={isOpen} aria-controls={disclosureId} onClick={() => toggle(folder.key)}>
                <span className={isOpen ? "tf-chevron tf-open" : "tf-chevron"}><Icon name="chevron" /></span>
                <span className="tf-folder-icon"><Icon name="folder" /></span>
                <span className="tf-name" title={folder.path ? `${folder.name}\n${folder.path}` : folder.name}>{folder.name}</span>
                {folder.hostName && (
                  <span className="tf-host" title={folder.hostName}>
                    <Icon name="monitor" /><span>{folder.hostName}</span>
                  </span>
                )}
              </button>
              {!showArchived && (
                <div className="tf-folder-actions">
                  {(folder.sectionId || folder.projectId) && (
                    <button type="button" className="tf-icon" title="Изменить папку" aria-label={`Изменить папку «${folder.name}»`}
                      onClick={() => editFolder(folder)}><Icon name="more" /></button>
                  )}
                  <button type="button" className="tf-icon" title="Новый тред в папке" aria-label={`Новый тред в папке «${folder.name}»`}
                    onClick={() => newThread(folder)}><Icon name="compose" /></button>
                </div>
              )}
            </div>
            <div id={disclosureId} className="tf-contents" hidden={!isOpen}>
              {isOpen && (folder.threads.length
                ? folder.threads.map((thread) => renderThread(thread))
                : <p className="tf-message">Папка пуста</p>)}
            </div>
          </section>
        );
      })}
      {showArchived && archive?.hasNextPage && (
        <button className="tf-load" type="button" disabled={archive.isFetchingNextPage}
          onClick={() => void archive.fetchNextPage().catch(() => setError("Не удалось загрузить архив."))}>
          Показать ещё
        </button>
      )}
    </div>
  );
}

export default definePluginApp((app) => {
  app.slots.experimental_threadList({
    id: "folders",
    title: "Thread Folders",
    description: "Collapsible folders with computer names.",
    component: FolderList,
  });
});
