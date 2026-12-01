# claude-mods

Small mods for Claude Code. Each one installs on its own.

## Install

In Claude Code, add the marketplace once:

```
/plugin marketplace add Aina-Carpentier/claude-mods
```

Then install the mods you want:

```
/plugin install waiting-signal@claude-mods
/plugin install split-view@claude-mods
```

Updates: `/plugin marketplace update claude-mods`.

## Mods

### waiting-signal

> 🔔 **You thought Claude was at your service? The tables have turned: you are now its faithful butler.**
>
> Your master only has to ring and you come running, tray in hand. Finished its answer? Ding, you come and read. Got a question? Ding, you come and answer. Asking for your permission? Ding, you come and approve. No more checking the tab every thirty seconds: it calls you.
>
> Bonus: you get to pick the bell's sound. Some dignity remains.

A soft sound when Claude waits for you: end of its answer, a question, a permission. Silent when you stop a turn yourself, open a dialog or run a local command. `/signal` opens its settings: on/off, volume, sound (test, then choose), ⏳ in the tab title, system notification. macOS, Linux and Windows. See [waiting-signal/README.md](waiting-signal/README.md).

### split-view

Questions in a clickable pane on the right, commands and thinking in a live activity log, tool rows hidden from the transcript. The mod writes the rules Claude needs for the pane to `~/.claude/rules/split-view.md`.

## License

MIT
