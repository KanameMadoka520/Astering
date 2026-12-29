"""Pin an isolated installer and proxy test to one local application archive."""

from dataclasses import dataclass
import re


@dataclass(frozen=True)
class Bundle:
    directory: str
    revision: str
    digest: str

    def locate(self, lab):
        if not (
            re.fullmatch(r"dist[0-9]+[a-z]", self.directory)
            and re.fullmatch(r"[a-f0-9]{40}", self.revision)
            and re.fullmatch(r"[a-f0-9]{64}", self.digest)
        ):
            raise ValueError("Invalid bundle directory, revision or SHA-256")
        folder = lab / self.directory
        path = folder / f"Astering-v3.0.0-dev-linux-amd64-{self.revision[:12]}.tar.gz"
        if folder.is_symlink() or path.is_symlink() or not path.is_file():
            raise ValueError("Expected a regular local release archive")
        return path


ORIGINAL = Bundle(
    "dist297a",
    "12e4d2296bfe1dcdd8dbdf24b50ed9028bff9acf",
    "dc282896dfd085e7461623d5cdbe9cb323e79382ff563479561088eecb9ba2ac",
)


def select_bundle(parser):
    parser.add_argument("--bundle", help="Private build directory name, e.g. dist325a")
    parser.add_argument("--commit", help="Full audited Git revision")
    parser.add_argument("--sha256", help="Expected archive digest from the build receipt")
    args = parser.parse_args()
    fields = args.bundle, args.commit, args.sha256
    if all(value is None for value in fields):
        return args, ORIGINAL
    if not all(fields):
        parser.error("--bundle, --commit and --sha256 must be specified together")
    return args, Bundle(*fields)
