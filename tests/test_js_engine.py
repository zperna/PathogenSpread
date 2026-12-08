"""
Runs webmap/test_engine_parity.mjs against webmap/engine.js using Node.js if
installed, else macOS JavaScriptCore (jsc). Verifies Phase 2/3 JS engine parity
with webmap/python_reference.json inside the normal pytest run.
"""

import shutil
import subprocess
from pathlib import Path

import pytest

PROJECT_ROOT = Path(__file__).resolve().parents[1]
PARITY_SCRIPT = PROJECT_ROOT / "webmap" / "test_engine_parity.mjs"
MACOS_JSC = Path("/System/Library/Frameworks/JavaScriptCore.framework/Versions/A/Helpers/jsc")


def _find_js_runtime():
    node = shutil.which("node")
    if node:
        return [node]
    if MACOS_JSC.exists():
        return [str(MACOS_JSC)]
    return None


def test_js_engine_parity_suite():
    runtime = _find_js_runtime()
    if runtime is None:
        pytest.skip("Neither node nor macOS jsc is available to run JS engine parity tests")

    proc = subprocess.run(
        [*runtime, str(PARITY_SCRIPT)],
        cwd=PROJECT_ROOT,
        capture_output=True,
        text=True,
        check=False,
    )
    assert proc.returncode == 0, (
        f"JS parity suite failed ({runtime[0]}):\nSTDOUT:\n{proc.stdout}\nSTDERR:\n{proc.stderr}"
    )
    assert "All " in proc.stdout and "JS engine tests passed." in proc.stdout
