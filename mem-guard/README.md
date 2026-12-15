# mem-guard

> 🧯 **Claude launched a type-check. Then a test run. Then, to be thorough, another type-check. Your fans take off, the mouse freezes, and the only thing still responsive is your heartbeat.**

mem-guard keeps the heavy JavaScript tools Claude runs (`tsc`, `vitest`, `jest`) from eating all your RAM:

- **One at a time.** A new one is refused while another already runs on the machine, from any session. Claude is told to wait for it to end, not to find a way around.
- **Not on an empty tank.** A new one is refused when free RAM is already under 20%. Claude is told to ask you to free some memory.
- **A safety net.** While they run, a watchdog checks free RAM every 2 seconds and stops them under 15%, with a toast and a system notification. A killed test run beats a frozen computer.

`/mem-guard` shows the state: free RAM, the limits, what runs, the last stop.

## Install

```
/plugin marketplace add Aina-Carpentier/claude-qol
/plugin install mem-guard@claude-qol
```

## Settings

In `/config`, or in `~/.claude/settings.json` under `pluginConfigs`:

| Setting | Default | Meaning |
|---|---|---|
| `startMinPercent` | 20 | A new heavy command is refused under this share of free RAM. |
| `killMinPercent` | 15 | Running heavy processes are stopped under this share of free RAM. |
| `extraCommands` | empty | A regular expression for more commands to treat as heavy, such as your project's test scripts: `yarn test:\|npm run build`. |

```json
{
  "pluginConfigs": {
    "mem-guard@claude-qol": {
      "options": { "startMinPercent": 25, "extraCommands": "yarn test:" }
    }
  }
}
```

## What counts

A heavy command is a Bash call that runs `tsc`, `vitest` or `jest`, directly or through `npx`, `yarn` (including `yarn workspace <name>`), `pnpm` (including `pnpm --filter <name>`), `bunx`, `npm exec` or `node_modules/.bin/`, or one that matches `extraCommands`. Mentioning them is fine: `grep vitest package.json` or `cat tsconfig.json` pass untouched. Quoted text and heredoc bodies are not read as commands.

The "one at a time" check looks at running processes, so two checks launched in the same second can both start.

The watchdog stops any `tsc`, `vitest` or `jest` process on the machine, including one you started yourself in a terminal while a session watches.

## Platforms

- **macOS**: free RAM is the kernel's memory level (`kern.memorystatus_level`), the figure Activity Monitor's memory pressure follows.
- **Linux, WSL**: `MemAvailable` over `MemTotal` from `/proc/meminfo`.
- **Windows**: not supported yet; mem-guard lets everything through.

If a check itself fails, mem-guard lets the command through: it never blocks your work because of its own error.
