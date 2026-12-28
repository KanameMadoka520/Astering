"""Restrict browser subprocesses to the engine runtime, excluding database credentials."""

import os
from pathlib import Path


def browser_env(lab: Path, engine: str):
    assert engine in ("chromium", "firefox", "webkit")
    allowed = (
        "PATH",
        "HOME",
        "LANG",
        "PLAYWRIGHT_BROWSERS_PATH",
        "LD_LIBRARY_PATH",
        "TMPDIR",
        "XDG_DATA_DIRS",
        "XDG_RUNTIME_DIR",
        "GIO_EXTRA_MODULES",
        "GST_PLUGIN_PATH_1_0",
        "__EGL_VENDOR_LIBRARY_DIRS",
        "LIBGL_DRIVERS_PATH",
        "LIBGL_ALWAYS_SOFTWARE",
        "EGL_PLATFORM",
    )
    env = {key: os.environ[key] for key in allowed if key in os.environ}
    if engine == "webkit" and (lab / "wk-browser").is_file():
        env["BROWSER_PATH"] = str(lab / "wk-browser")
    env.update(GIO_USE_PROXY_RESOLVER="dummy", GSETTINGS_BACKEND="memory", ENGINE=engine)
    return env
