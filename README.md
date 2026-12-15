# claude-qol

Quality-of-life mods for Claude Code: small things that make long sessions nicer. Each one installs on its own.

## Install

In Claude Code, add the marketplace once:

```
/plugin marketplace add Aina-Carpentier/claude-qol
```

Then install the mods you want:

```
/plugin install waiting-signal@claude-qol
/plugin install split-view@claude-qol
/plugin install disk-doctor@claude-qol
```

Updates: `/plugin marketplace update claude-qol`.

## Mods

### waiting-signal

> 🔔 **You thought Claude was at your service? The tables have turned: you are now its faithful butler.**
>
> Your master only has to ring and you come running, tray in hand. Finished its answer? Ding, you come and read. Got a question? Ding, you come and answer. Asking for your permission? Ding, you come and approve. No more checking the tab every thirty seconds: it calls you.
>
> Bonus: you get to pick the bell's sound. Some dignity remains.

A soft sound when Claude waits for you: end of its answer, a question, a permission. Silent when you stop a turn yourself, open a dialog or run a local command. `/signal` opens its settings: on/off, volume, sound (test, then choose), ⏳ in the tab title, system notification. macOS, Linux and Windows. See [waiting-signal/README.md](waiting-signal/README.md).

![The Signal tab](waiting-signal/assets/signal-tab.png)

### split-view

> 🗒️ **Claude asked you a question. Forty lines ago. Somewhere between three tool calls, a diff, and a heartfelt paragraph about edge cases. You missed it. It's still waiting. It will wait forever. It is very polite about it.**

Claude is brilliant, but it writes like it's paid by the line, and its questions hide in the middle like a needle in a haystack of `Read`, `Grep` and `Bash`. split-view gives it a desk on the right side of your screen and asks it to keep things tidy:

![split-view: questions, commands and gauges beside the chat](split-view/assets/split-view.png)


- **Questions**: every question Claude asks you lands in a pane, one line each, clickable. Answer without scrolling, squinting or archaeology. Only the questions of its latest reply stay, so no ghosts from three answers ago.
- **Commands**: a live log of what Claude is doing, in plain words ("Runs the tests", "Reads register.tsx") instead of raw tool names. You can finally tell whether it's fixing your bug or reading the same file for the fifth time.
- **A quieter transcript**: the tool rows are hidden from the chat, which goes back to being a conversation instead of a server log.
- **Gauges**: context used, rate limits, and your machine's CPU, RAM, disk and I/O, so you know whether it's thinking hard or your laptop is just melting.
- **A session title**, generated from your first request (or your own with `/titre`), so your ten open tabs stop all being called "claude".

Commands: `/split-view on|off`, `/split-view lang fr|en`. The mod writes the few rules Claude needs for the pane (put questions on their own line, describe each command) to `~/.claude/rules/split-view.md`; they apply from the next session.

Result: you read what matters, and Claude talks to itself in the corner, like a true genius. See [split-view/README.md](split-view/README.md).

### disk-doctor

> 💾 **"Your disk is almost full." Thanks, macOS. Full of what? System Settings shows a grey bar called "System Data", and you are on your own.**

`/disk` tells you what fills your disk and what you can free: package caches, build output, `node_modules`, Docker, simulators and emulators, each with its size, how safe it is to remove, and the exact command. Old projects come first, linked `node_modules` are skipped, and each scan says what grew since the last one. `/disk deep` finds the biggest folders and files in the background. Claude can read the same report when you ask why your disk is full. It never deletes anything. macOS, Linux and WSL. See [disk-doctor/README.md](disk-doctor/README.md).

## License

MIT
