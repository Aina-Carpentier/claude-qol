# split-view

> 🗒️ **Claude asked you a question. Forty lines ago. Somewhere between three tool calls, a diff, and a heartfelt paragraph about edge cases. You missed it. It's still waiting. It will wait forever. It is very polite about it.**

split-view gives Claude a desk on the right side of your screen and asks it to keep things tidy.

![split-view: questions, commands and gauges beside the chat](assets/split-view.png)

## What you get

- **Questions**: every question Claude asks you lands in a pane, one line each, clickable. Only the questions of its latest reply stay.
- **Commands**: a live log of what Claude does, in plain words ("Runs the tests", "Reads register.tsx") instead of raw tool names.
- **A quieter transcript**: tool rows are hidden from the chat.
- **Gauges**: context used, rate limits, and the machine's CPU, RAM, disk and I/O.
- **A session title**, generated from your first request, or your own with `/titre`.

## Use

- `/split-view on|off`: show or hide the pane.
- `/split-view lang fr|en`: the pane's language, and the language Claude writes command descriptions in.
- `/titre <title>`: name the session.

## How it works

The pane only lists what Claude marks for it, so the mod writes a few rules for Claude to `~/.claude/rules/split-view.md`: put each question on its own line starting with `❓ `, describe each command with a verb, write no notes between tool calls. They apply from the next session.
