---
name: powershell-windows
description: PowerShell Windows patterns. Critical pitfalls, operator syntax, error handling.
when_to_use: "When working on Windows systems, writing PowerShell scripts, or using Windows-specific commands. NOT for macOS/Linux."
allowed-tools: Read, Write, Edit, Glob, Grep, Bash
---

# PowerShell Windows Patterns

> Critical patterns and pitfalls for Windows PowerShell.

---

## 1. Operator Syntax Rules

### CRITICAL: Parentheses Required

| ❌ Wrong | ✅ Correct |
|----------|-----------|
| `if (Test-Path "a" -or Test-Path "b")` | `if ((Test-Path "a") -or (Test-Path "b"))` |
| `if (Get-Item $x -and $y -eq 5)` | `if ((Get-Item $x) -and ($y -eq 5))` |

**Rule:** Each cmdlet call MUST be in parentheses when using logical operators.

---

## 2. Unicode/Emoji Restriction

### CRITICAL: No Unicode in Scripts

| Purpose | ❌ Don't Use | ✅ Use |
|---------|-------------|--------|
| Success | ✅ ✓ | [OK] [+] |
| Error | ❌ ✗ 🔴 | [!] [X] |
| Warning | ⚠️ 🟡 | [*] [WARN] |
| Info | ℹ️ 🔵 | [i] [INFO] |
| Progress | ⏳ | [...] |

**Rule:** Use ASCII characters only in PowerShell scripts.

---

## 3. Null Check Patterns

### Always Check Before Access

| ❌ Wrong | ✅ Correct |
|----------|-----------|
| `$array.Count -gt 0` | `$array -and $array.Count -gt 0` |
| `$text.Length` | `if ($text) { $text.Length }` |

---

## 4. String Interpolation

### Complex Expressions

| ❌ Wrong | ✅ Correct |
|----------|-----------|
| `"Value: $($obj.prop.sub)"` | Store in variable first |

**Pattern:**
```
$value = $obj.prop.sub
Write-Output "Value: $value"
```

---

## 5. Error Handling

### ErrorActionPreference

| Value | Use |
|-------|-----|
| Stop | Production & automation scripts (fail fast, allows try/catch to catch non-terminating errors) |
| Continue | Interactive terminal session default only |
| SilentlyContinue | Suppress expected non-critical noise on specific cmdlets with `-ErrorAction` |

### Try/Catch Pattern

- Don't return inside try block
- Use finally for cleanup
- Return after try/catch

---

## 6. File Paths

### Windows Path Rules

| Pattern | Use |
|---------|-----|
| Literal path | `C:\Users\User\file.txt` |
| Variable path | `Join-Path $env:USERPROFILE "file.txt"` |
| Relative | `Join-Path $ScriptDir "data"` |

**Rule:** Use Join-Path for cross-platform safety.

---

## 7. Array Operations

### Correct Patterns

| Operation | Syntax |
|-----------|--------|
| Empty array | `$array = @()` |
| Add item | `$array += $item` |
| ArrayList add | `$list.Add($item) | Out-Null` |

---

## 8. JSON Operations

### CRITICAL: Depth Parameter

| ❌ Wrong | ✅ Correct |
|----------|-----------|
| `ConvertTo-Json` | `ConvertTo-Json -Depth 10` |

**Rule:** Always specify `-Depth` for nested objects.

### File Operations

| Operation | Pattern |
|-----------|---------|
| Read | `Get-Content "file.json" -Raw | ConvertFrom-Json` |
| Write | `$data | ConvertTo-Json -Depth 10 | Out-File "file.json" -Encoding UTF8` |

---

## 9. Common Errors

| Error Message | Cause | Fix |
|---------------|-------|-----|
| "parameter 'or'" | Missing parentheses | Wrap cmdlets in () |
| "Unexpected token" | Unicode character | Use ASCII only |
| "Cannot find property" | Null object | Check null first |
| "Cannot convert" | Type mismatch | Use .ToString() |
| `Start-Process: Cannot validate argument on parameter 'FilePath'` | cmd syntax `start "" app.exe` in PowerShell | `Start-Process 'app.exe' -ArgumentList '--a','--b'` |

---

## 9b. Background Processes and Stray Console Windows

A console program (`ssh.exe`, `node.exe`, `nvm.exe`) started by a parent that has **no
console** (`pythonw`, a scheduled task, a GUI app, an agent's hidden shell) gets a new
visible window. Repeated launches mean a window popping up every few seconds.

| Symptom | Cause | Fix |
| --- | --- | --- |
| Empty terminal titled `...\OpenSSH\ssh.exe` keeps appearing | `pythonw` script respawning `ssh` | `subprocess.call(..., creationflags=subprocess.CREATE_NO_WINDOW)` |
| Dialog "Terminal Only: NVM for Windows should be run from a terminal" | `nvm` called without a TTY (npm `preinstall`, agents, CI) | Skip version switching when `!process.stdin.isTTY \|\| process.env.CI`; print the command for the human instead |
| Window flashes from a scheduled task | Task runs `powershell.exe` without hiding | `-WindowStyle Hidden`, or `conhost.exe --headless <exe>` |

Find who spawns it (parent chain of the process):

```powershell
$all = Get-CimInstance Win32_Process
$all | Where-Object Name -eq 'ssh.exe' | ForEach-Object {
    $parent = $all | Where-Object ProcessId -eq $_.ParentProcessId
    '{0} <- {1}: {2}' -f $_.ProcessId, $parent.Name, $parent.CommandLine
}
```

A respawn loop also needs **backoff**: double the wait while the child dies fast, so a
persistent failure does not reconnect every few seconds.

---

## 10. Script Template

```powershell
# Strict mode
Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

# Paths
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path

# Main
try {
    # Logic here
    Write-Output "[OK] Done"
    exit 0
}
catch {
    Write-Warning "Error: $_"
    exit 1
}
```

---

> **Remember:** PowerShell has unique syntax rules. Parentheses, ASCII-only, and null checks are non-negotiable.
