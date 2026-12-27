"""Generate a private, standalone Chinese review of a complete SDK observation run."""
import argparse
import csv
import json
from pathlib import Path
import re
from observe import frozen_catalog, SUITES, check_run, digest, report

HERE = Path(__file__).resolve().parent


def read(path):
    with path.open(encoding='utf-8-sig',newline='') as source:
        return list(csv.reader(source))[1:]


def build(folder):
    ledger=frozen_catalog(folder)
    run = json.loads((folder/'run.json').read_text())
    if not re.fullmatch('[a-f0-9]{64}', run['binary_sha256']):
        raise SystemExit('Missing executable hash')
    expected = set(SUITES)
    if set(run['suites']) != expected or len(run['suites']) != len(expected):
        raise SystemExit('A full combined run is required')
    for name in expected:
        raw = json.loads((folder/(name+'.json')).read_text())
        if raw['suite'] != name or raw['catalog'] != digest(ledger):
            raise SystemExit('Method list changed during this run')
        if raw['fingerprint'] != digest(SUITES[name]):
            raise SystemExit('Source changed since this run: '+name)
    report(folder)
    seen = read(folder/'index.csv')
    rows = []
    for case, observations in zip(read(ledger), seen, strict=True):
        if case[:3] != observations[:3]:
            raise SystemExit('Mismatched API indexes')
        # The published fields come from the API contract, source locations
        # and redacted result index. Never include log contents or raw URLs.
        key,name,verb,path,_,state,code,effect,access,limits,_,remaining = case
        old,new,positive,other = observations[3:]
        if not set((positive+' '+other).split()) <= expected:
            raise SystemExit('Unknown suite')
        if not all(re.fullmatch('[1-5][0-9]{2}', value) for value in (old+' '+new).split()):
            raise SystemExit('Bad HTTP metadata')
        rows.append(dict(key=key,name=name,verb=verb,path=path,state=state,code=code,effect=effect,
                         access=access,limits=limits,remaining=remaining,old=old,new=new,
                         positive=positive,other=other,group='ok' if positive else 'only' if new else 'none'))
    if len(rows) != 369:
        raise SystemExit('Incomplete baseline')
    data = json.dumps(dict(rows=rows,sha=run['binary_sha256'],count=len(expected)),ensure_ascii=False)
    template = (HERE/'witness_report.html').read_text()
    out = folder/'report.html'
    out.write_text(template.replace('/*EVIDENCE*/',data.replace('<',r'\u003c')),encoding='utf-8')
    return out


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('run')
    print(build(check_run(parser.parse_args().run)).name)
