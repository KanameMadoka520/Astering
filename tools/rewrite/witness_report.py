"""Generate a private, standalone Chinese review of a complete SDK observation run."""
import argparse
import csv
import json
from pathlib import Path
import re
from observe import CATALOG, frozen_catalog, SUITES, check_run, digest, report, integration_evidence

HERE = Path(__file__).resolve().parent


def read(path):
    with path.open(encoding='utf-8-sig',newline='') as source:
        return list(csv.reader(source))[1:]


def build(folder, reviewed=False):
    ledger=frozen_catalog(folder)
    run = json.loads((folder/'run.json').read_text())
    if not re.fullmatch('[a-f0-9]{64}', run['binary_sha256']):
        raise SystemExit('Missing executable hash')
    expected = set(SUITES)
    if set(run['suites']) != expected or len(run['suites']) != len(expected):
        raise SystemExit('A full combined run is required')
    separate = integration_evidence(folder,run)
    for name in expected:
        raw = json.loads((folder/(name+'.json')).read_text())
        if raw['suite'] != name or raw['catalog'] != digest(ledger):
            raise SystemExit('Method list changed during this run')
        if raw['fingerprint'] != digest(SUITES[name]):
            raise SystemExit('Source changed since this run: '+name)
    report(folder)
    seen = read(folder/'index.csv')
    # A sign-off written after recording does not replace the raw evidence.
    # frozen_catalog checked the five immutable identity cells of every row.
    annotations = CATALOG if reviewed else ledger
    rows = []
    for case, observations in zip(read(annotations), seen, strict=True):
        if case[:3] != observations[:3]:
            raise SystemExit('Mismatched API indexes')
        # The published fields come from the API contract, source locations
        # and redacted result index. Never include log contents or raw URLs.
        key,name,verb,path,_,state,code,effect,access,limits,_,remaining = case
        old,new,positive,other = observations[3:]
        integration=' '.join(map(str,sorted(separate.get(key,()))))
        if reviewed and state=='已验证' and not (positive or integration):
            raise SystemExit('Review and positive observations disagree: '+key)
        if not set((positive+' '+other).split()) <= expected:
            raise SystemExit('Unknown suite')
        if not all(re.fullmatch('[1-5][0-9]{2}', value) for value in (old+' '+new).split()):
            raise SystemExit('Bad HTTP metadata')
        rows.append(dict(key=key,name=name,verb=verb,path=path,state=state,code=code,effect=effect,
                         access=access,limits=limits,remaining=remaining,old=old,new=new,
                         positive=positive,other=other,integration=integration,
                         group='ok' if positive else 'host' if integration else 'pending'))
    if len(rows) != 369:
        raise SystemExit('Incomplete baseline')
    data = json.dumps(dict(rows=rows,sha=run['binary_sha256'],host=run['integration']['contract_host'],
                           count=len(expected),reviewed=reviewed,notes=digest(annotations)),ensure_ascii=False)
    template = (HERE/'witness_report.html').read_text()
    out = folder/('reviewed.html' if reviewed else 'report.html')
    out.write_text(template.replace('/*EVIDENCE*/',data.replace('<',r'\u003c')),encoding='utf-8')
    return out


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('run')
    parser.add_argument('--reviewed',action='store_true',help='Use current annotations with this exact frozen HTTP run.')
    args=parser.parse_args()
    print(build(check_run(args.run),args.reviewed).name)
