# Window guard (DEM-ZNK-FEA-532)

Windows only. Re-enables visible windows that are left disabled (`WS_DISABLED`), closes only the
nvm "Terminal Only" dialog, and blocks `nvm` in Git Bash.

## Problem

Running `nvm.exe` from Git Bash opens an owned "Terminal Only" dialog that disables its owner window.
The dialog can also end up disabled, so the whole window looks frozen and the user cannot click it.

## Commands

```
zenkit window-guard status [--json]   # task, nvm block and disabled windows (read only)
zenkit window-guard fix               # repair frozen windows now
zenkit window-guard install           # install the ZenKit-WindowGuard task and the nvm block
zenkit window-guard uninstall         # remove the task and the nvm block (keeps logs)
```

`install` needs no admin rights. The task is revived by a `-Once` trigger with a 5 minute repetition.
It runs at normal priority: with the scheduler default (below normal) it took 23 s to act at 100% CPU.

## Rules

`Get-WindowGuardPlan` (in `WindowGuard.psm1`) applies these in order to each visible window:

- **a.** The nvm culprit (class `#32770`, process `nvm`, title `Terminal Only`, with an owner) is closed, enabled or not. At most 3 attempts, then one `give-up`.
- **b.** Enabled, cloaked, empty-title or overlay windows (`WS_EX_TRANSPARENT`, `WS_EX_TOOLWINDOW`, `WS_EX_NOACTIVATE`) are left alone.
- **c.** A window that owns a visible modal is left alone (the disabling is intentional). `PseudoConsoleWindow`, `IME` and `MSCTFIME UI` do not count.
- **d.** A window with an enabled, visible task modal of another class on the same thread is left alone (MB_TASKMODAL, WPF `ShowDialog`).
- **e.** A window is re-enabled only after it has been disabled for 10 seconds.
- **f.** After 3 guard enables, a window that is disabled again is left alone; one `give-up` is logged.
- **g.** Otherwise the window is re-enabled. A hung window is never sent `EnableWindow`.

## Files

- `WindowGuard.psm1`: the pure plan, labels, the nvm block functions.
- `WindowNative.cs`: Win32 snapshot, enable and close (compiled with `Add-Type`, C# 5). The cheap pass (`HasCandidates`, exported as `Test-WindowGuardCandidate`) checks each iteration in one EnumWindows pass without a full snapshot; `watch.ps1` skips the snapshot and the plan when no window is tracked and none is a candidate.
- `watch.ps1`: the resident watcher (single instance, mutex `Local\ZenKitWindowGuard`).
- `status.ps1`, `fix.ps1`, `install-task.ps1`, `uninstall-task.ps1`: the commands.
- `nvm-bash-block.sh`: the extensionless `nvm` file written next to `nvm.exe`.
- `cli.mjs`: the `zenkit window-guard` entry point.
- Runtime copies go to `%USERPROFILE%\.zenkit\window-guard\bin`; logs to `%USERPROFILE%\.zenkit\window-guard\log` (one JSONL file per day, 14 days kept).

## What it never does

- Never closes any dialog except the nvm "Terminal Only" culprit.
- Never kills a process.
- Never logs window titles (titles can carry customer names).
- Never touches a file it did not write: a foreign `nvm` file is left alone.

## Limits

- Typing `nvm.exe` in full bypasses the block. The watcher still closes the dialog it opens.
- A non-elevated watcher cannot repair elevated windows.

## Undo

```
zenkit window-guard uninstall
```

This removes the task, the managed `nvm` block and the runtime copy. `nvm.exe` is never touched.

## Tests

```
pwsh -NoProfile -Command "Import-Module Pester -MinimumVersion 5.0.0; Invoke-Pester scripts/window-guard/WindowGuard.Tests.ps1 -Output Detailed"
node --test scripts/window-guard/cli.test.mjs
```

The Pester suite never touches the real task, the real nvm folder or real windows.

### Live test (manual, opt-in)

```
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/window-guard/live-test.ps1 [-UseInstalled]
```

It opens its own test windows, finds them by the PID it started, and prints PASS/FAIL per case
(A: a disabled window is re-enabled; B and C: a form under a real modal stays disabled; D: the watcher it
started uses less than 2% of one core over 20 s, printed as a number, or `SKIP D` with an installed watcher).
It closes only the PIDs it started. It is not part of `quality.sh`.
