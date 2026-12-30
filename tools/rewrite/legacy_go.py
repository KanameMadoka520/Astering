"""Offline Go environment for the disposable .81 compatibility programs."""

import os
from pathlib import Path
import subprocess


def go_environment(scratch: Path) -> dict[str, str]:
    settings = ('GOPATH', 'GOMODCACHE', 'GOCACHE', 'GOROOT')
    env = {
        'PATH': os.environ.get('PATH', os.defpath),
        'LC_ALL': 'C',
        'GOENV': 'off',
        'GOFLAGS': '-mod=readonly -p=1 -buildvcs=false',
        'GOMAXPROCS': '1',
        'GOPROXY': 'off',
        'GOSUMDB': 'off',
        'GOTELEMETRY': 'off',
        'GOTOOLCHAIN': 'local',
        'GOWORK': 'off',
    }
    # Resolve the shared caches without inheriting application or shell configuration.
    discovery = dict(env)
    for key in ('HOME', 'XDG_CACHE_HOME', *settings):
        if key in os.environ:
            discovery[key] = os.environ[key]
    output = subprocess.check_output(['go', 'env', *settings], cwd=scratch,
                                     env=discovery, text=True)
    env.update(zip(settings, output.splitlines(), strict=True))
    env.update(HOME=str(scratch), TMPDIR=str(scratch))
    return env
