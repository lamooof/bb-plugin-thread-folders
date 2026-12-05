# Thread Folders for BB

A replacement for BB’s sidebar thread list. It uses BB’s live data. Unfiled
threads appear under project folders grouped by computer. A folder displays the
computers of its threads.

## Order

Drag a folder by its row to reorder the list. The order is stored in the
plugin's KV storage, so every window and device shares it. New folders appear
at the end.

## Folders on disk

The plus beside **Папки** adds a folder backed by a real directory on a server
(the local machine by default):

- **Новая** — browse to a location and enter a name; the plugin creates
  `<location>/<name>` on that server and registers it as a BB project.
- **Открыть** — browse to an existing directory (like Codex's "open folder") and
  register it as a BB project. The name defaults to the directory name.

Threads started in such a folder run in that directory. The last location used
on each server is remembered in the browser.

**⋯** on a disk folder renames it in BB or removes it. Removing deletes the BB
project and its threads; the directory and its files stay on disk.

## Section folders

Folders created by earlier versions are BB thread sections with no directory.
They keep working: **⋯** renames them, changes their server, or deletes them
(their threads stay and become unfiled). The server of a section folder is
stored in the plugin's KV storage and is preselected for new threads in it.

Use **Переместить в папку** in a thread’s menu to file a thread into a section
folder. The compose icon on a folder opens BB’s new-thread composer for it.

## Build

`npm ci`, `npm run typecheck`, and `bb plugin build` build and check the
plugin. Install with `bb plugin install .`. Choose **Thread Folders** under
**Settings → Appearance → Sidebar**. Choosing **Thread list** restores BB’s
bundled list.
