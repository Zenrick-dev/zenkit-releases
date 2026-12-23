#!/usr/bin/env python3
"""
Lint Runner - Unified linting and type checking
Runs appropriate linters based on project type.

Usage:
    python lint_runner.py <project_path>

Supports:
    - Node.js: npm run lint, npx tsc --noEmit
    - Python: ruff check, mypy

Exit codes (and "status" in the JSON report):
    0 passed, 1 failed, 3 not_run (no linter configured, or one is missing; this is not a pass)
"""

import subprocess
import sys
import json
import platform
import shutil
from pathlib import Path
from datetime import datetime

# Fix Windows console encoding
try:
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')
except:
    pass


def detect_project_type(project_path: Path) -> dict:
    """Detect project type and available linters."""
    result = {
        "type": "unknown",
        "linters": []
    }
    
    # Node.js project
    package_json = project_path / "package.json"
    if package_json.exists():
        result["type"] = "node"
        try:
            pkg = json.loads(package_json.read_text(encoding='utf-8-sig'))
            if not isinstance(pkg, dict):
                raise ValueError("the top level is not an object")
            for key in ("scripts", "dependencies", "devDependencies"):
                if not isinstance(pkg.get(key, {}), dict):
                    raise ValueError(f'"{key}" is not an object')
            scripts = pkg.get("scripts", {})
            deps = {**pkg.get("dependencies", {}), **pkg.get("devDependencies", {})}
            
            # Check for lint script
            if "lint" in scripts:
                result["linters"].append({"name": "npm lint", "cmd": ["npm", "run", "lint"]})
            elif "eslint" in deps:
                result["linters"].append({"name": "eslint", "cmd": ["npx", "eslint", "."]})
            
            # Check for TypeScript
            if "typescript" in deps or (project_path / "tsconfig.json").exists():
                result["linters"].append({"name": "tsc", "cmd": ["npx", "tsc", "--noEmit"]})

        except (OSError, ValueError) as e:
            raise ValueError(f"Invalid package.json: {e}") from e

    # Python project
    if (project_path / "pyproject.toml").exists() or (project_path / "requirements.txt").exists():
        result["type"] = "python"
        
        # Check for ruff
        result["linters"].append({"name": "ruff", "cmd": ["ruff", "check", "."]})
        
        # Check for mypy
        if (project_path / "mypy.ini").exists() or (project_path / "pyproject.toml").exists():
            result["linters"].append({"name": "mypy", "cmd": ["mypy", "."]})
    
    return result


def run_linter(linter: dict, cwd: Path) -> dict:
    """Run a single linter and return results."""
    result = {
        "name": linter["name"],
        "passed": False,
        "not_run": False,
        "output": "",
        "error": ""
    }
    
    try:
        cmd = linter["cmd"]
        
        # Windows compatibility for npm/npx
        if platform.system() == "Windows":
            if cmd[0] in ["npm", "npx"]:
                # Force .cmd extension on Windows
                if not cmd[0].lower().endswith(".cmd"):
                    cmd[0] = f"{cmd[0]}.cmd"
        
        # With a shell a missing binary is only a localized message, so look it up first.
        if shutil.which(cmd[0]) is None:
            raise FileNotFoundError(cmd[0])

        proc = subprocess.run(
            cmd,
            cwd=str(cwd),
            capture_output=True,
            text=True,
            encoding='utf-8',
            errors='replace',
            timeout=120,
            shell=platform.system() == "Windows" # Shell=True often helps with path resolution on Windows
        )
        
        result["output"] = proc.stdout[:2000] if proc.stdout else ""
        result["error"] = proc.stderr[:500] if proc.stderr else ""
        result["passed"] = proc.returncode == 0
        # A POSIX shell exits 127 when the lint script calls a missing command.
        result["not_run"] = proc.returncode == 127
        
    except FileNotFoundError:
        result["not_run"] = True
        result["error"] = f"Command not found: {linter['cmd'][0]}"
    except subprocess.TimeoutExpired:
        result["error"] = "Timeout after 120s"
    except Exception as e:
        result["error"] = str(e)
    
    return result


def label(result: dict) -> str:
    if result["not_run"]:
        return "[NOT RUN]"
    return "[PASS]" if result["passed"] else "[FAIL]"


def main():
    project_path = Path(sys.argv[1] if len(sys.argv) > 1 else ".").resolve()
    
    print(f"\n{'='*60}")
    print(f"[LINT RUNNER] Unified Linting")
    print(f"{'='*60}")
    print(f"Project: {project_path}")
    print(f"Time: {datetime.now().strftime('%Y-%m-%d %H:%M:%S')}")
    
    # Detect project type
    try:
        project_info = detect_project_type(project_path)
    except ValueError as e:
        print(f"[FAIL] {e}")
        output = {
            "script": "lint_runner",
            "project": str(project_path),
            "type": "node",
            "checks": [],
            "status": "failed",
            "passed": False,
            "message": str(e)
        }
        print("\n" + json.dumps(output, indent=2))
        sys.exit(1)
    print(f"Type: {project_info['type']}")
    print(f"Linters: {len(project_info['linters'])}")
    print("-"*60)
    
    if not project_info["linters"]:
        print("[NOT RUN] No linters found for this project type.")
        output = {
            "script": "lint_runner",
            "project": str(project_path),
            "type": project_info["type"],
            "checks": [],
            "status": "not_run",
            "passed": False,
            "message": "No linters configured"
        }
        print("\n" + json.dumps(output, indent=2))
        sys.exit(3)
    
    # Run each linter
    results = []
    
    for linter in project_info["linters"]:
        print(f"\nRunning: {linter['name']}...")
        result = run_linter(linter, project_path)
        results.append(result)
        
        print(f"  {label(result)} {linter['name']}")
        if not result["passed"] and result["error"]:
            print(f"  Error: {result['error'][:200]}")
    
    # Summary
    print("\n" + "="*60)
    print("SUMMARY")
    print("="*60)
    
    for r in results:
        print(f"{label(r)} {r['name']}")
    
    # A failure outranks a check that did not run; either one is not a pass.
    if any(not r["passed"] and not r["not_run"] for r in results):
        status = "failed"
    elif any(r["not_run"] for r in results):
        status = "not_run"
    else:
        status = "passed"
    
    output = {
        "script": "lint_runner",
        "project": str(project_path),
        "type": project_info["type"],
        "checks": results,
        "status": status,
        "passed": status == "passed"
    }
    
    print("\n" + json.dumps(output, indent=2))
    
    sys.exit({"passed": 0, "failed": 1, "not_run": 3}[status])


if __name__ == "__main__":
    main()
