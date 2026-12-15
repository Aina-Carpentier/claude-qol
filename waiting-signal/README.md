# waiting-signal

Tells you when Claude Code waits for you: a soft sound when Claude finishes its answer, asks you a question or needs a permission. It stays silent when you stop a turn yourself (Esc, Ctrl+C), open a dialog (double Esc) or run a local command such as `/signal`.

## Use

- `/signal` opens the Signal tab: turn the signal on or off, set the volume, test the sounds and choose one, then press Done. Changes are saved at once and shared by every open session.

  ![The Signal tab](assets/signal-tab.png)

- Options: **Tab ⏳** puts ⏳ in the terminal tab title while Claude waits; **Notification** also shows a system notification (off by default).
- The tab title is the session name set with `/rename` (the folder name otherwise), with ⏳ in front while Claude waits. Renaming the tab by hand in the terminal freezes its title: rename with `/rename`.
- Shortcuts: `/signal on`, `/signal off`, `/signal sound <name>`.

## Systems

- macOS: system sounds through `afplay`, notification through `osascript`.
- Linux: freedesktop sounds through `paplay`, notification through `notify-send` (both must be installed).
- Windows and WSL: sounds from `C:\Windows\Media` and toasts through PowerShell; no volume setting.

Linux and Windows have not been tested yet: report what does not work.

## VS Code

The ⏳ shows in a VS Code terminal tab only when its title uses the title the program sets. In VS Code settings:

```json
"terminal.integrated.tabs.title": "${sequence}${separator}${process}"
```
