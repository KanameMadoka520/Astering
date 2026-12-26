"""Compare the two untouched project fixtures on the isolated old and new HTTP servers."""
from compare_lab import check,call

for name in ['ICE','ATLAS']:
    project=next(p['id'] for p in call('/projects')['items'] if p['identifier']==name)
    year=call(f'/projects/timeline?project={project}&year=2026')['first_year']
    for endpoint in ['history','timeline']:
        prefix=f'/projects/{endpoint}?project={project}&year={year}'
        for query in ['', '&timezone=Asia/Shanghai','&timezone=America/New_York','&page=2', '&day='+str(year)+'-01-01']:
            check(prefix+query)
        print(name,endpoint,'matched UTC, Shanghai, New York, second page and exact date')
