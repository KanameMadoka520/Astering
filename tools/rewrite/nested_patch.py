"""Profile and Compass nested AutoPatch roundtrips. All text here is fabricated."""
from patch_formats import SHORT
from roundtrip import clients, rehearse

PROFILE='/user/settings/general'


def exercise(base, history, write):
    req, owner, reader, editor, stranger=clients(base)
    for entry,tags in history:
        assert req(entry)['tags']==tags
        assert req(PROFILE)['frontend_settings']['a3']['size']==17
    if not write:
        return
    space=req('/compass/spaces',dict(title='星辰航道',theme='solar'),status=201)
    path='/compass/spaces/'+str(space['id'])
    entry=req(path+'/entries',dict(title='初版',theme='inherit',kind='principle',state='active',tags=['星光']),status=201)
    route='/compass/entries/'+str(entry['id'])

    def patch(url,raw,expected):
        result=owner.patch(base+'/v2'+url,headers={'Content-Type':SHORT},data=raw.encode(),timeout=10)
        assert result.status_code==200,(url,raw,result.status_code)
        after=req(url)
        for k,v in expected.items():
            assert after[k]==v,(k,after[k],v)
        print(url,raw,'passed',flush=True)

    patch(path,'{title: 海边的研究站, motto: "保留方向, 认真检查"}',{'title':'海边的研究站'})
    patch(route,'{tags[]: 新增, title: 第二版}',dict(tags=['星光','新增'],title='第二版'))
    patch(route,'{tags[^0]: 前言}',dict(tags=['前言','星光','新增']))
    patch(route,'{tags[1]: 海岸}',dict(tags=['前言','海岸','新增']))
    patch(route,'{tags[0]: undefined}',dict(tags=['海岸','新增']))
    tags=['北侧','西岸','岛屿, 礁石']
    patch(route,'{tags: [北侧, 西岸, "岛屿, 礁石"]}',dict(tags=tags))
    patch(PROFILE,'{frontend_settings.a3 {size: 16, sidebar: true}}',{})
    patch(PROFILE,'{frontend_settings.a3.size: 17}',{})
    assert req(PROFILE)['frontend_settings']['a3']==dict(size=17,sidebar=True)
    patch(PROFILE,'{frontend_settings.a3 {marker: 待删除}}',{})
    patch(PROFILE,'{frontend_settings.a3 {marker: undefined}}',{})
    remaining=req(PROFILE)['frontend_settings']
    if history:
        assert remaining=={'a3':dict(size=17,sidebar=True)}
    else:
        # .81 clears the whole JSON field for this shorthand. Retain the
        # fixture's other preferences for subsequent cross-version reads.
        assert remaining is None
        patch(PROFILE,'{frontend_settings.a3 {size: 17, sidebar: true}}',{})
    history.append((route,tags))


if __name__=='__main__':
    rehearse(exercise, compass=True)
