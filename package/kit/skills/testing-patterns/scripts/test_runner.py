#!/usr/bin/env python3
"""
Test Runner - Unified test execution and coverage reporting
Runs tests and generates coverage report based on project type.

Usage:
    python test_runner.py <project_path> [--coverage]

Supports:
    - Node.js: npm test, jest, vitest
    - Python: pytest, unittest

Exit codes (and "status" in the JSON report):
    0 passed, 1 failed, 3 not_run (nothing ran; this is not a pass)
"""

import re
import shutil
import subprocess
import sys
import json
from pathlib import Path
from datetime import datetime

# Fix Windows console encoding
try:
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')
except:
    pass


ANSI_CODES = re.compile(r'\x1b\[[0-9;]*m')
# node --test: "# pass 5" (TAP) or "ℹ pass 5" (spec).
NODE_COUNT = re.compile(r'^(?:#|ℹ) (pass|fail) (\d+)\s*$', re.MULTILINE)
# Jest "Tests:  5 passed, 5 total", Vitest "Tests  5 passed (5)".
JS_SUMMARY = re.compile(r'^\s*Tests(?::|\s)\s*((?:\d+ |no tests).*)$', re.MULTILINE)
# pytest "=== 2 failed, 3 passed in 0.12s ===" (no "=" bars with -q).
PYTEST_SUMMARY = re.compile(
    r'^(?:=+ )?((?:no tests ran|\d+ (?:passed|failed|skipped|deselected|xfailed|xpassed|errors?|warnings?))'
    r'.*?) in [\d.]+s\b.*$',
    re.MULTILINE,
)


# mocha "  3 passing (12ms)", "  1 failing".
MOCHA_COUNT = re.compile(r'^\s*(\d+) (passing|failing)\b', re.MULTILINE)
# unittest "Ran 5 tests in 0.001s", then "OK", "OK (skipped=2)" or "FAILED (failures=1, errors=1)".
UNITTEST_RAN = re.compile(r'^Ran (\d+) tests? in [\d.]+s[ \t]*$', re.MULTILINE)
UNITTEST_END = re.compile(r'^(?:OK|FAILED|NO TESTS RAN)(?: \(([^)]*)\))?[ \t]*$', re.MULTILINE)
# Playwright "  3 passed (2s)", "  2 skipped" (no duration on skip-only lines).
PLAYWRIGHT_SUMMARY = re.compile(
    r'^\s*(\d+ (?:passed|failed|skipped|flaky)\b(?: \([^)]*\))?)[ \t]*$',
    re.MULTILINE,
)


def unittest_counts(output: str):
    """Return [(word, n)] from a unittest summary, or None when there is no complete one."""
    ran = UNITTEST_RAN.search(output)
    end = UNITTEST_END.search(output)
    if ran is None or end is None:
        return None
    details = dict((key.strip(), int(n)) for key, n in re.findall(r'([a-z ]+?)=(\d+)', end.group(1) or ''))
    failed = details.get('failures', 0) + details.get('errors', 0)
    passed = max(int(ran.group(1)) - failed - details.get('skipped', 0), 0)
    return [('passed', passed), ('failed', failed)]


def count_tests(output: str):
    """Return (passed, failed) read from the runner summaries, or None if there is none."""
    output = ANSI_CODES.sub('', output)
    node = NODE_COUNT.findall(output)
    mocha = [(word, n) for n, word in MOCHA_COUNT.findall(output)]
    unit = unittest_counts(output)
    lines = JS_SUMMARY.findall(output) + PYTEST_SUMMARY.findall(output) + PLAYWRIGHT_SUMMARY.findall(output)
    if node or mocha or unit is not None or lines:
        counts = node + mocha + (unit or []) + [
            (word, n) for line in lines for n, word in re.findall(r'(\d+) (passed|failed)\b', line)
        ]
    else:
        # Unknown runner: take whatever counts it prints.
        found = {word: re.search(rf'(\d+)\s+{word}\b', output, re.IGNORECASE) for word in ("passed", "failed")}
        counts = [(word, match.group(1)) for word, match in found.items() if match]
        if not counts:
            return None
    passed = sum(int(n) for word, n in counts if word.startswith("pass"))
    failed = sum(int(n) for word, n in counts if word.startswith("fail"))
    return passed, failed


def detect_test_framework(project_path: Path) -> dict:
    """Detect test framework and commands."""
    result = {
        "type": "unknown",
        "framework": None,
        "cmd": None,
        "coverage_cmd": None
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
            
            # Check for test script
            if "test" in scripts:
                result["framework"] = "npm test"
                result["cmd"] = ["npm", "test"]
                
                # Try to detect specific framework for coverage
                if "vitest" in deps:
                    result["framework"] = "vitest"
                    result["coverage_cmd"] = ["npx", "vitest", "run", "--coverage"]
                elif "jest" in deps:
                    result["framework"] = "jest"
                    result["coverage_cmd"] = ["npx", "jest", "--coverage"]
            elif "vitest" in deps:
                result["framework"] = "vitest"
                result["cmd"] = ["npx", "vitest", "run"]
                result["coverage_cmd"] = ["npx", "vitest", "run", "--coverage"]
            elif "jest" in deps:
                result["framework"] = "jest"
                result["cmd"] = ["npx", "jest"]
                result["coverage_cmd"] = ["npx", "jest", "--coverage"]

        except (OSError, ValueError) as e:
            raise ValueError(f"Invalid package.json: {e}") from e

    # Python project
    if (project_path / "pyproject.toml").exists() or (project_path / "requirements.txt").exists():
        result["type"] = "python"
        result["framework"] = "pytest"
        result["cmd"] = ["python", "-m", "pytest", "-v"]
        result["coverage_cmd"] = ["python", "-m", "pytest", "--cov", "--cov-report=term-missing"]
    
    return result


def run_tests(cmd: list, cwd: Path) -> dict:
    """Run tests and return results."""
    result = {
        "passed": False,
        "not_run": False,
        "output": "",
        "error": "",
        "tests_run": 0,
        "tests_passed": 0,
        "tests_failed": 0
    }
    
    try:
        proc = subprocess.run(
            # which() finds npm.cmd / npx.cmd on Windows.
            [shutil.which(cmd[0]) or cmd[0], *cmd[1:]],
            cwd=str(cwd),
            capture_output=True,
            text=True,
            encoding='utf-8',
            errors='replace',
            timeout=300  # 5 min timeout for tests
        )
        
        result["output"] = proc.stdout[:3000] if proc.stdout else ""
        result["error"] = proc.stderr[:500] if proc.stderr else ""
        result["passed"] = proc.returncode == 0
        
        # Jest writes its summary to stderr, so read both streams.
        output = (proc.stdout or "") + "\n" + (proc.stderr or "")
        counts = count_tests(output)
        if counts:
            result["tests_passed"], result["tests_failed"] = counts
            result["tests_run"] = sum(counts)

        # A summary with nothing passed or failed on exit 0 ran nothing. Exit code 5 is
        # pytest's "no tests collected"; jest and vitest say it in words.
        nothing_on_success = counts == (0, 0) and proc.returncode == 0
        no_tests = re.search(r'No tests? (files )?found', output, re.IGNORECASE)
        no_pytest = proc.returncode != 0 and re.search(r': No module named pytest\s*$', output, re.MULTILINE)
        if no_pytest:
            result["error"] = "pytest is not installed: No module named pytest"
        if result["tests_run"] == 0 and (
            nothing_on_success or no_tests or no_pytest or ("pytest" in cmd and proc.returncode == 5)
        ):
            result["not_run"] = True
            result["passed"] = False

    except FileNotFoundError:
        result["not_run"] = True
        result["error"] = f"Command not found: {cmd[0]}"
    except subprocess.TimeoutExpired:
        result["error"] = "Timeout after 300s"
    except Exception as e:
        result["error"] = str(e)
    
    return result


def main():
    project_path = Path(sys.argv[1] if len(sys.argv) > 1 else ".").resolve()
    with_coverage = "--coverage" in sys.argv
    
    print(f"\n{'='*60}")
    print(f"[TEST RUNNER] Unified Test Execution")
    print(f"{'='*60}")
    print(f"Project: {project_path}")
    print(f"Coverage: {'enabled' if with_coverage else 'disabled'}")
    print(f"Time: {datetime.now().strftime('%Y-%m-%d %H:%M:%S')}")
    
    # Detect test framework
    try:
        test_info = detect_test_framework(project_path)
    except ValueError as e:
        print(f"[FAIL] {e}")
        output = {
            "script": "test_runner",
            "project": str(project_path),
            "type": "node",
            "framework": None,
            "status": "failed",
            "passed": False,
            "message": str(e)
        }
        print("\n" + json.dumps(output, indent=2))
        sys.exit(1)
    print(f"Type: {test_info['type']}")
    print(f"Framework: {test_info['framework']}")
    print("-"*60)
    
    if not test_info["cmd"]:
        print("[NOT RUN] No test framework found for this project.")
        output = {
            "script": "test_runner",
            "project": str(project_path),
            "type": test_info["type"],
            "framework": None,
            "status": "not_run",
            "passed": False,
            "message": "No tests configured"
        }
        print("\n" + json.dumps(output, indent=2))
        sys.exit(3)
    
    # Choose command
    cmd = test_info["coverage_cmd"] if with_coverage and test_info["coverage_cmd"] else test_info["cmd"]
    
    print(f"Running: {' '.join(cmd)}")
    print("-"*60)
    
    # Run tests
    result = run_tests(cmd, project_path)
    
    # Print output (truncated)
    if result["output"]:
        lines = result["output"].split("\n")
        for line in lines[:30]:
            print(line)
        if len(lines) > 30:
            print(f"... ({len(lines) - 30} more lines)")
    
    # Summary
    print("\n" + "="*60)
    print("SUMMARY")
    print("="*60)
    
    status = "not_run" if result["not_run"] else "passed" if result["passed"] else "failed"

    if status == "passed":
        print("[PASS] All tests passed")
    elif status == "not_run":
        print("[NOT RUN] No test was executed")
        if result["error"]:
            print(f"Error: {result['error'][:200]}")
    else:
        print("[FAIL] Some tests failed")
        if result["error"]:
            print(f"Error: {result['error'][:200]}")
    
    if result["tests_run"] > 0:
        print(f"Tests: {result['tests_run']} total, {result['tests_passed']} passed, {result['tests_failed']} failed")
    
    output = {
        "script": "test_runner",
        "project": str(project_path),
        "type": test_info["type"],
        "framework": test_info["framework"],
        "tests_run": result["tests_run"],
        "tests_passed": result["tests_passed"],
        "tests_failed": result["tests_failed"],
        "status": status,
        "passed": result["passed"]
    }
    if status == "not_run" and result["error"]:
        output["message"] = result["error"]

    print("\n" + json.dumps(output, indent=2))

    sys.exit({"passed": 0, "failed": 1, "not_run": 3}[status])


if __name__ == "__main__":
    main()
