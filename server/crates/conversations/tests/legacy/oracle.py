"""Compile the synthetic conversation oracle against the archived .81 Go module."""

import argparse
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[4]
sys.path.insert(0, str(ROOT / 'tools/rewrite'))
from legacy_go import go_environment
from legacy_source import checkout


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, default=ROOT / 'server/target/conversations-oracle')
    output = parser.parse_args().output.resolve()
    with checkout() as src, tempfile.TemporaryDirectory(prefix='astering-v81-oracle-') as scratch:
        source = src / 'a3_oracle.go'
        shutil.copyfile(HERE / 'main.go', source)
        output.parent.mkdir(parents=True, exist_ok=True)
        subprocess.run(['go', 'build', '-o', output, source], cwd=src,
                       env=go_environment(Path(scratch)), check=True)


if __name__ == '__main__':
    main()
