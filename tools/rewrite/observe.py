"""Measure request witnesses in successful isolated suites, with no request data on disk.

Usage: tools/rewrite/lab run python3 -B tools/rewrite/observe.py --out RUN [suite ...]
Use --report RUN to compile a redacted per-SDK index. Never advances PARITY.csv.
"""
import argparse
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
import csv
from dataclasses import dataclass
from hashlib import sha256
import ipaddress
import json
import os
from pathlib import Path
import re
import runpy
import subprocess as sp
import sys
import tempfile
from threading import Lock
import traceback
from urllib.parse import urlsplit
from unittest.mock import patch

import requests

ROOT = Path(__file__).resolve().parents[2]
HERE = Path(__file__).resolve().parent
CATALOG = ROOT / 'docs/rewrite/PARITY.csv'

# These checks call http_lab. Give each a fresh clone and fresh file space.
SINGLE = 'board calendar cover deletion features labels project relations repeat schedule team_version tree'.split()
# These own their disposable databases and launch the old and new processes.
PAIRED = '''assignees automations bulk checklist discussion duplicate edits export favorites filters import
            layouts legacy lifecycle mail mcp order ownership project_copy routine subtasks task_search webhooks bark'''.split()
CROSS = '''assignee_contention automations_clock legacy_grants project_keys webhooks_queue legacy_matrix
           read_matrix anonymous_http subtasks_scale media_lifecycle comment_contention agent_lifecycle
           shared_records bot_records storage_access background_access patch_formats profile_patch
           link_records nested_patch related_events record_formats record_contention identity_contract
           identity_factors identity_timezones identity_budget legacy_zones markdown_http dav_markdown
           record_effects record_options attachment_contention named_requests settings_contract teams_contract
           agent_shapes credential_audit credential_pairs directory_contract bots_contract avatar_contract
           notification_contract drive_inputs bot_retention bark_contract recovery_contract export_contract
           storage_legacy_refs storage_receipts retirement_contract public_contract drive_transport
           storage_queries push_settings subscription_contract filters_contract handshake_contract compass_contract
           empty_pagination shares_contract showcase_contract automation_contract notes_contract system_contract
           accounts_contract routine_contract routine_guard mcp_contract versions_contract board_contract
           projects_contract entry_contract tasks_contract tasks_contention task_links_contract
           attachment_references chat_contract task_attachments recurrence_wire
           import_contract feature_gates_contract management_contract time_contract backdrop_contract'''.split()
# Existing identity fixture. No destructive tests, external services or licence overrides.
MODULES = '''admin client_notifications collaboration compass dav drive notes notifications
             realtime retirement shares showcase system time_entries tokens versions'''.split()
PEERS = "oidc_tls oidc_legacy private_mcp_tls private_models private_planka identity_links provider_contract".split()
SUITES = {name: HERE / (name + '_http.py') for name in SINGLE + PAIRED}
SUITES.update({name: HERE / (name + '.py') for name in CROSS + PEERS})
if os.environ.get('ASTERING_SYNTHETIC_VOICE'):
    SUITES['voice_corpus'] = HERE / 'voice_corpus.py'
SUITES.update({'app_' + name: ROOT / 'server/crates/app/src' / name / 'interop.py' for name in MODULES})
SUITES['app_storage'] = ROOT / 'server/crates/app/src/drive/personal_storage/interop.py'
AUTH = ROOT / 'server/crates/identity/tests'
CHAT = ROOT / 'server/crates/conversations/tests/legacy'
SUITES.update({name: CHAT / ('verify_' + name + '.py') for name in ('saved','catalog')})
SUITES['conversations'] = CHAT / 'verify_roundtrip.py'
SUITES['identity'] = AUTH / 'interop.py'
SUITES.update({'app_' + name: AUTH/(name+'.py') for name in ('continuity','replay')})
SUITES.update({'app_' + name: AUTH / name / 'interop.py' for name in ('deletion','oauth')})
SUITES.update({'app_key_' + name: ROOT / 'server/crates/app/src/tokens' / (name+'_interop.py')
               for name in ('personal','profile','task','team')})


def digest(path):
    h = sha256()
    with path.open('rb') as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b''):
            h.update(chunk)
    return h.hexdigest()


def integration_evidence(folder, run):
    """Only the disposable host may contribute to this distinct coverage class."""
    assets = run.get('integration', {})
    if 'provider_contract' not in run['suites']:
        if assets:
            raise SystemExit('Unexpected integration metadata')
        return {}
    if (set(assets) != {'contract_host','contract_host.rs','catalogue_peer.py'}
        or assets['catalogue_peer.py'] != digest(HERE/'providers/catalogue_peer.py')
        or assets['contract_host.rs'] != digest(ROOT/'server/crates/app/examples/contract_host.rs')
        or not re.fullmatch('[a-f0-9]{64}', assets['contract_host'])
        or assets['contract_host'] == run['binary_sha256']):
        raise SystemExit('Inconsistent integration host, peer or binary identity')
    raw = json.loads((folder/'provider_contract.json').read_text())
    allowed = {'SDK-%03d'%n for n in (65,66,67,115,122,125,167)}
    records = {key:codes for key,engine,codes in raw['requests'] if engine=='embedded' and key in allowed}
    if set(records) != allowed or any(
        200 not in values or 401 not in values or not all(type(c) is int and 100<=c<600 for c in values)
        for values in records.values()
    ):
        raise SystemExit('Incomplete authenticated and anonymous provider evidence')
    return records


@dataclass(frozen=True)
class PathSpec:
    key: str
    name: str
    method: str
    pattern: tuple

    @classmethod
    def parse(cls, key, name, method, path):
        parts = path.strip('/').split('/')
        return cls(key, name, method, tuple(None if re.fullmatch(r'{[^/{}]+}', s) else s for s in parts))


def frozen_catalog(folder):
    # Sign-off notes may evolve after a run. Replaying a historical report
    # requires the exact ledger bytes recorded by the suites and the current
    # SDK contract (including the permalink), not today's sign-off notes.
    path=folder/'catalog.csv'
    if path.is_symlink():
        raise SystemExit('Refusing linked catalogue')
    if not path.exists():
        return CATALOG
    def contract(source):
        with source.open(encoding='utf-8-sig',newline='') as stream:
            return [row[:5] for row in csv.reader(stream)]
    if contract(path)!=contract(CATALOG):
        raise SystemExit('SDK contract changed')
    return path


def catalog():
    with CATALOG.open(encoding='utf-8-sig', newline='') as f:
        rows = list(csv.reader(f))[1:]
    result = [PathSpec.parse(*row[:4]) for row in rows]
    assert len(result) == len({row.key for row in result}) == 369
    assert len({(row.method, row.pattern) for row in result}) == len(result)
    return result


class Observer:
    def __init__(self, network):
        self.network = network
        self.embedded_port = None
        self.by_shape = defaultdict(list)
        self.lock = Lock()
        self.seen = defaultdict(set)
        self.last = None
        for row in catalog():
            self.by_shape[row.method, len(row.pattern)].append(row)

    def match(self, method, path):
        if not path.startswith('/api/v2/'):
            return None
        parts = path[len('/api/v2/'):].removesuffix('/').split('/')
        if not all(parts):
            return None
        candidates = [row for row in self.by_shape[method, len(parts)]
                      if all(seg is None or seg == part for seg, part in zip(row.pattern, parts))]
        if not candidates:
            return None
        # The router resolves literal endpoints before placeholders.
        return min(candidates, key=lambda row: tuple(v is None for v in row.pattern)).key

    def record(self, method, url, code):
        target = urlsplit(url)
        if target.scheme != 'http' or not target.hostname or not target.port:
            return
        try:
            ip = ipaddress.ip_address(target.hostname)
        except ValueError:
            return
        if str(ip) == '127.0.0.1' and target.port >= 1024:
            server = 'embedded' if target.port == self.embedded_port else 'rust'
        elif ip in self.network and target.port == 3456:
            server = 'old'
        else:
            return
        key = self.match(method, target.path)
        if key:
            with self.lock:
                self.seen[key, server].add(code)
                self.last = (key,server,code)

    def failed(self,request,error):
        """Only report the fixed catalogue identity and transport exception class."""
        path = urlsplit(request.url).path
        key = self.match(request.method, path)
        if key and isinstance(error, requests.RequestException):
            # Leave actual requests, headers and exception text out of logs.
            error.astering_method = key

    def hook(self):
        send = requests.adapters.HTTPAdapter.send

        def observe(adapter, request, *args, **kwargs):
            try:
                result = send(adapter, request, *args, **kwargs)
            except requests.RequestException as error:
                self.failed(request, error)
                raise
            self.record(request.method, request.url, result.status_code)
            return result
        return patch.object(requests.adapters.HTTPAdapter, 'send', observe)

    def save(self, path, source):
        data = {'suite': source, 'fingerprint': digest(SUITES[source]),
                'catalog': digest(frozen_catalog(path.parent)),
                'requests': [[key, server, sorted(codes)] for (key, server), codes in sorted(self.seen.items())]}
        with path.open('x') as out:
            json.dump(data, out, sort_keys=True)


def exercise(name):
    try:
        runpy.run_path(str(SUITES[name]), run_name='__main__')
    except SystemExit as exc:
        if exc.code not in (0, None):
            raise


def run_single(name):
    import restore
    with tempfile.TemporaryDirectory() as work, restore.database('a') as db:
        root = Path(work)
        files = root/'files'
        files.mkdir()
        archive = root/'dump'
        restore.restore(db, archive, restore.dump('reference', archive))
        for restricted in ([False, True] if name == 'features' else [False]):
            sys.modules.pop('http_lab', None)
            sys.argv[:] = [str(SUITES[name])]
            if name == 'features':
                sys.argv.append('restricted' if restricted else 'default')
            url = os.environ['DATABASE_URL'].rsplit('/', 1)[0] + '/' + db
            with restore.new(db, files, restricted=restricted) as base:
                with patch.dict(os.environ, LAB_ORIGIN=base.removesuffix('/api'), DATABASE_URL=url):
                    exercise(name)


def child(name, path):
    import restore
    restore.verify_lab()
    network = restore.out('docker', 'network', 'inspect', '-f',
                          '{{(index .IPAM.Config 0).Subnet}}', restore.lab['NETWORK'])
    observer = Observer(ipaddress.ip_network(network))
    sys.argv[:] = [str(SUITES[name])]
    sys.path.insert(0,str(SUITES[name].parent))
    try:
        with observer.hook():
            if name == 'provider_contract':
                import provider_contract
                provider_contract.main(observer)
            elif name in SINGLE:
                run_single(name)
            else:
                exercise(name)
    except (Exception, SystemExit) as exc:
        exc.witness = observer.last
        raise
    if not any(key[1] == 'rust' for key in observer.seen):
        raise SystemExit('No Rust SDK requests observed')
    observer.save(path, name)


def check_run(raw):
    if not re.fullmatch(r'[a-zA-Z0-9_-]{1,48}', raw):
        raise SystemExit('Invalid experiment identifier')
    root = Path(os.environ['ASTERING_LAB_DIR']).resolve(strict=True)
    return root / ('observe-' + raw)


def run(args, folder):
    if args._one:
        if args._one not in SUITES or not folder.is_dir() or folder.is_symlink():
            raise SystemExit('Unknown suite')
        try:
            return child(args._one, folder/(args._one + '.json'))
        except (Exception, SystemExit) as exc:
            # Even failing suites can include generated passwords and bearer tokens in
            # exception strings. Only persist code locations and the exception class.
            frames = traceback.extract_tb(exc.__traceback__)
            summary = [type(exc).__name__]
            last = getattr(exc,'witness',None)
            if last:
                key, role, code = last
                if re.fullmatch(r'SDK-[0-9]{3}',key) and role in ('old','rust','embedded') and type(code) is int:
                    summary.append(f'last {role} {key} {code}')
            cause = exc
            for _ in range(5):
                if cause is None:
                    break
                key = getattr(cause, "astering_method", None)
                if isinstance(cause, requests.RequestException) and key and re.fullmatch(r"SDK-[0-9]{3}",key):
                    summary.append(key+" "+type(cause).__name__)
                    break
                cause = cause.__cause__
            if isinstance(exc, AssertionError) and len(exc.args)==1 and isinstance(exc.args[0], tuple):
                summary.extend('http ' + str(code) for code in exc.args[0]
                               if type(code) is int and 100 <= code <= 599)
            for f in frames:
                if Path(f.filename).resolve().is_relative_to(ROOT):
                    summary.append(f'{Path(f.filename).name} {f.name} L{f.lineno}')
            (folder/(args._one + '.error')).write_text('\n'.join(summary))
            return 1
    names = args.suites or list(SUITES)
    if not set(names) <= set(SUITES) or len(set(names)) != len(names):
        raise SystemExit('Invalid suite list')
    folder.mkdir(mode=0o700, exist_ok=False)
    (folder/'catalog.csv').write_bytes(CATALOG.read_bytes())
    binary = ROOT / 'server/target' / os.environ.get('ASTERING_TEST_PROFILE', 'debug') / 'astering'
    components = {}
    if 'provider_contract' in names:
        components = {
            'contract_host': binary.with_name('contract_host'),
            'contract_host.rs': ROOT/'server/crates/app/examples/contract_host.rs',
            'catalogue_peer.py': HERE/'providers/catalogue_peer.py',
        }
    def fingerprint():
        files = []
        for path in (binary,*components.values()):
            if path.is_symlink() or not path.is_file():
                raise SystemExit('Missing or linked evidence component')
            state = path.stat()
            files.append((state.st_dev, state.st_ino, state.st_size, state.st_mtime_ns, state.st_ctime_ns))
        return tuple(files)
    stamp = fingerprint()
    rev = sp.check_output(['git', 'rev-parse', 'HEAD'], cwd=ROOT, text=True).strip()
    provenance = {'git': rev, 'dirty': bool(sp.check_output(['git','status','--porcelain'],cwd=ROOT)),
                  'binary_sha256': digest(binary), 'suites': names}
    if components:
        provenance['integration']={name:digest(path) for name,path in components.items()}
    (folder/'run.json').write_text(json.dumps(provenance, indent=2))
    def check(name):
        if fingerprint() != stamp:
            raise SystemExit('Binary changed during experiment. Start a new run.')
        result = sp.run([sys.executable,'-Bu',__file__,'--out',args.out,'--_one',name],
                        stdout=sp.DEVNULL, stderr=sp.DEVNULL)
        output = folder / (name + '.json')
        if fingerprint() != stamp or result.returncode or not output.is_file():
            output.unlink(missing_ok=True)
            print(name, 'FAIL', result.returncode, flush=True)
            return 1
        print(name, 'PASS', flush=True)
        return 0

    # Interop modules use the same test-only identity DB. Never run two at once.
    def shared(name):
        return name.startswith('app_') or name == 'identity'

    with ThreadPoolExecutor(max_workers=2) as workers:
        regular = [workers.submit(check, name) for name in names if not shared(name)]
        failures = sum(check(name) for name in names if shared(name))
        failures += sum(f.result() for f in regular)
    report(folder)
    return int(bool(failures))


def report(folder):
    observed = defaultdict(set)
    sources = defaultdict(set)
    run = json.loads((folder/'run.json').read_text())
    catalog_hash = digest(frozen_catalog(folder))
    complete = []
    for name in run['suites']:
        path = folder / (name + '.json')
        if not path.exists():
            continue
        data = json.loads(path.read_text())
        if data['suite'] != name or data['catalog'] != catalog_hash:
            raise SystemExit('Suite or catalogue changed during observation: '+name)
        complete.append(name)
        for key, server, codes in data['requests']:
            observed[key, server].update(codes)
            for code in codes:
                if server == 'rust':
                    sources[key, 200 <= code < 300].add(name)
    counts = defaultdict(int)
    with (folder/'index.csv').open('w', encoding='utf-8-sig', newline='') as output:
        writer = csv.writer(output)
        writer.writerow(['序号','SDK 方法','HTTP','旧版状态码','新版状态码','新版 2xx 所在套件','新版其他响应所在套件'])
        for row in catalog():
            old = observed[row.key, 'old']
            new = observed[row.key, 'rust']
            ok = sources[row.key, True]
            other = sources[row.key, False]
            counts['success' if ok else 'other' if new else 'absent'] += 1
            writer.writerow([row.key, row.name, row.method, *[' '.join(map(str,sorted(x)))
                             for x in (old,new,ok,other)]])
    print(f'{len(complete)}/{len(run["suites"])} suites',dict(counts),flush=True)


def main():
    if not __debug__:
        raise SystemExit('Assertions required')
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument('--out')
    mode.add_argument('--report')
    parser.add_argument('--_one', help=argparse.SUPPRESS)
    parser.add_argument('suites', nargs='*')
    args = parser.parse_args()
    folder = check_run(args.out or args.report)
    if args.report:
        report(folder)
        return
    return run(args,folder)


if __name__ == '__main__':
    raise SystemExit(main())
