"""Reproduce the canonical 369-operation compatibility input from the old SDK generator."""
import csv
import json
from pathlib import Path
import subprocess as sp
import tempfile
import sys

from legacy_go import go_environment
from legacy_source import checkout

ROOT=Path(__file__).resolve().parents[2]
SPEC=ROOT/'server/contracts/sdk-v81.json'
SOURCE="""package main
import (
 "encoding/json"
 "os"
 apiv2 "github.com/KanameMadoka520/Astering/pkg/routes/api/v2"
)
func main(){
 api,err:=apiv2.NewCanonicalAPI()
 if err!=nil{panic(err)}
 if err=json.NewEncoder(os.Stdout).Encode(api.OpenAPI());err!=nil{panic(err)}
}
"""


def render(data):
    doc=json.loads(data)
    with (ROOT/'docs/rewrite/PARITY.csv').open(encoding='utf-8-sig') as file:
        expected={(row[2],row[3]) for row in list(csv.reader(file))[1:]}
    got={(method.upper(),path) for path,obj in doc['paths'].items()
         for method in obj if method in ('get','put','post','patch','delete')}
    if got!=expected or len(got)!=369 or doc['servers']!=[{'url':'/api/v2'}]:
        raise ValueError(f'Compatibility manifest drift: {sorted(expected ^ got)[:10]}')
    return (json.dumps(doc,ensure_ascii=False,sort_keys=True,indent=2)+'\n').encode()


if __name__=='__main__':
    with checkout() as src, tempfile.TemporaryDirectory(prefix='astering-v81-contract-') as work:
        source=src/'a3_contract.go'
        source.write_text(SOURCE)
        content=render(sp.check_output(['go','run',source],cwd=src,env=go_environment(Path(work))))
    if sys.argv[1:]==['--update']:
        SPEC.write_bytes(content)
    if SPEC.read_bytes()!=content:
        raise SystemExit('Canonical contract changed')
    print("Verified 369 methods and canonical schema snapshot.")
