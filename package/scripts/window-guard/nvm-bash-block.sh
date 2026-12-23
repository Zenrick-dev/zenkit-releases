#!/bin/sh
# zenkit-window-guard
# Managed by ZenKit (DEM-ZNK-FEA-532). Removed by: zenkit window-guard uninstall
# nvm.exe opens a dialog that freezes the focused window when run from Git Bash.
echo "nvm is blocked in Git Bash on this machine: it freezes the focused window." >&2
echo "Check the version with: node --version. To run nvm, open CMD or PowerShell." >&2
exit 1
