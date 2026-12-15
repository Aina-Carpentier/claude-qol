# disk-doctor

> 💾 **"Your disk is almost full." Thanks, macOS. Full of what? System Settings shows a grey bar called "System Data", and you are on your own.**

disk-doctor tells you what fills your disk and what you can free, the developer way: caches, build output, `node_modules`, Docker, simulators, emulators. For each one it gives the size, how safe it is to remove, and the exact command. **It never deletes anything itself.**

```
/disk          the report (re-measured at most every 10 minutes)
/disk refresh  measure again now
/disk deep     biggest folders and files under your home, in the background
```

Ask Claude "why is my disk full?" and it reads the same report through the `disk_report` tool. At session start, a toast warns you when free space is low.

## Install

```
/plugin marketplace add Aina-Carpentier/claude-qol
/plugin install disk-doctor@claude-qol
```

## What it looks at

- **The volume**: total, used, free, local snapshots and swap. On macOS, Finder may show more free space, because it counts purgeable space.
- **What you can free**, largest first, from 100 MB up:
  - package caches: npm, Yarn, pnpm, Bun, pip, Homebrew, Gradle, Cargo, Go, CocoaPods;
  - Xcode: DerivedData, Archives, device support, simulators;
  - Android emulators and SDK;
  - Docker: what `docker system df` says is reclaimable out of its total, or the size of its disk image when Docker is stopped (it never starts Docker);
  - Claude Code transcripts, app caches, logs, Trash, Downloads.

  Each line is marked **safe** (rebuilt automatically) or **review** (your data, or slow to rebuild).
- **Your projects**: `node_modules`, `.next`, `.turbo`, `dist`, `build`, `target`, `coverage`, `Pods`… grouped by git repository (each worktree on its own line). Projects untouched for 3 months come first. Linked `node_modules` (shared between worktrees) are skipped, because deleting a link frees nothing. Git worktrees whose folder is gone are listed with `git worktree prune`.
- **What grew**: each scan is kept, and the report ends with what changed since the last one: "free space −4.2 GB; grew most: Docker +3.1 GB".
- **What it could not measure** is listed as such, never counted as zero, and an "unaccounted" line shows the space the report does not explain.

Scans run at low priority (`taskpolicy -b` on macOS, `nice` and `ionice` on Linux), so they don't slow down your work. The first `/disk` can take a minute or two on a big projects folder; later ones within 10 minutes reuse it. On macOS, reading Downloads, Desktop or Documents may make the system ask your terminal for access once; the Trash needs Full Disk Access, and is listed as "not measured" without it.

Cleanup commands for build folders (`dist`, `build`, `target`…) are only given when git ignores the folder, so a committed `dist/` is never offered for deletion.

## Settings

In `/config`:

| Setting | Default | Meaning |
|---|---|---|
| `projectRoots` | `~/Repositories,~/Projects,~/projects,~/code,~/dev,~/src,~/workspace` | Folders that hold your projects. |
| `lowFreePercent` | 10 | Warn at session start under this share of free space; 0 turns it off. |

## Platforms

macOS, Linux and WSL. Not supported on Windows yet.
