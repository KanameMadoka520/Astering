"""Reviewed per-suite observations. A generated HTTP coverage report alone is insufficient.

The mapping is static. Do not generate expected outcomes from the run being
checked. A group can depend on an older suite without signing off all of it.
"""
from dataclasses import dataclass, field


@dataclass
class Requirements:
    anonymous: dict[int,int] = field(default_factory=dict)
    positive: set[int] = field(default_factory=set)
    checks: set[tuple[str,str,int,int]] = field(default_factory=set)

    def require(self, suite, cases, status=200, engines=('old','rust')):
        for index in cases:
            for engine in engines:
                self.checks.add((suite,engine,index,status))

    def local(self, suite, cases, status=200):
        self.require(suite,cases,status,engines=('rust',))

    def signed(self, suite, statuses, engines=('old','rust')):
        for i,codes in statuses.items():
            assert any(200<=code<300 for code in codes)
            self.positive.add(i)
            for code in codes:
                self.require(suite,[i],code,engines=engines)


def content(r):
    """Note and transcript, scheduler, public schedule, project link, SMTP and telemetry checks."""
    r.signed('notes_contract',{
        131:[200,401,422],132:[201,401,422],133:[200,401],134:[200,400,401,422],
        135:[204,401,404],136:[200,401,404,422],137:[200,401,404,409,422],
        138:[200,401,404,422],139:[201,400,401,404,422],140:[201,401,404,409,422],
        141:[201,401,404,422],142:[200,401,404,422],143:[201,401,404,422],144:[201,401,404,422],
    })
    r.require('notes_contract',range(131,145),403,engines=('old',))
    r.local('notes_contract',[135,139,141,144],409)
    r.local('notes_contract',[135],422)
    r.local('notes_contract',[135,140,144],500)
    r.signed('automation_contract',{
        15:[200,401,422],16:[201,400,401,422],17:[204,401,404,409,422],18:[200,401,404,422],
        19:[200,401,404,409,422],20:[201,400,401,404,409,422],21:[200,401,404,422],22:[200,401,404,422],
    })
    r.local('automation_contract',[20],403)
    # Public slugs use an unpublished handle in the read matrix.
    r.anonymous[218]=404
    r.signed('showcase_contract',{
        218:[200,404,422],222:[200,400,422],223:[200,400,422],224:[200],
        225:[200,400,422],226:[200],
    })
    r.require('anonymous_http',[222,223,225,226],401)
    r.require('read_matrix',[224],401)
    r.require('app_showcase',[218,222,223,224])
    r.local('app_showcase',[218],503)
    r.local('app_showcase',[222,223,224,225,226],401)
    r.signed('shares_contract',{
        170:[200,403,422],171:[201,400,403,422],172:[204,403,404],173:[200,304,403,404],
    })
    r.require('read_matrix',[170,173],401)
    r.require('anonymous_http',[171,172],401)
    r.require('app_shares',[170,173])
    r.require('app_shares',[171],201)
    r.require('app_shares',[172],204)
    r.local('app_shares',[171],400)
    r.local('app_shares',[173],304)
    r.signed('system_contract',{
        234:[200,403],235:[201,400,403,409,422],236:[200],237:[200],
    })
    r.local('app_system',[234,235,236,237],401)
    r.local('app_system',[234,235],500)
    r.require('read_matrix',[234,236,237],401)
    r.require('anonymous_http',[235],401)


def workspace(r):
    """AI integration controls, administration, version recovery, views, routines."""
    r.signed('mcp_contract',{
        109:[200,401],340:[200,401],341:[200,304,401,409,422],342:[200,400,401,409,422],
    })
    for code in (400,401,422):
        r.require('mcp_contract',[343],code)
    r.require('mcp_contract',[109,340,341,342,343],403,engines=('old',))
    r.local('mcp_contract',[340,342],503)
    r.signed('private_mcp_tls',{343:[200,403,409,502]},engines=('rust',))
    r.signed('accounts_contract',{
        229:[200,401,403,422],230:[200,401],231:[200,401,403,422],
        232:[200,401,403,404,409,422,503],233:[200,401,403,404,409,422,503],
        238:[200,401],239:[200,401,403,422],
    })
    r.require('accounts_contract',[230,238],403,engines=('old',))
    r.signed('routine_contract',{
        272:[200,401,403,404,412,422],273:[200,304,401,403,422,500],274:[200,401,403,404,422,500],
        275:[200,401,403,422],276:[200,401,403,422,500],277:[200,400,401,403,422,500],
        278:[200,400,401,403,409,422,500],279:[200,401,403,422],280:[200,401,403,422,500],
    })
    r.local('routine_contract',[273,277],409)
    r.local('routine_contract',[274,275,279,280],400)
    r.signed('versions_contract',{
        187:[200,403,422],188:[200,409,422,500],189:[200,403],191:[200,422],
        192:[204,403,422,500],193:[200,403,404,422],194:[200,422],195:[200,404,422],
        196:[200,304,401,403,422],197:[200,403,422],198:[200,403,409,422,500],
    })
    r.signed('versions_contract',{190:[200,304,409,422]},engines=('rust',))
    r.require('versions_contract',[190],304,engines=('old',))
    r.require('versions_contract',[190],422,engines=('old',))
    r.signed('board_contract',{
        199:[200,401,403],200:[201,401,403,422,500],201:[204,401,403,500],
        202:[200,401,403],203:[200,304,401,403,422,500],204:[200,401,403,422,500],
        205:[200,401,403],206:[201,401,403,422,500],207:[200,400,401,403],
        208:[204,401,403,500],209:[200,401,403,422,500],210:[200,401,403,412,422,500],
        211:[200,400,401,403,422],212:[200,400,401,403,409,422,500],213:[200,401,403],
        268:[200,401,403,422,500],
    })
    r.local('board_contract',[203],409)
    r.local('board_contract',[206,268],400)


GROUPS={'content':content,'workspace':workspace}


def requirements(names):
    result=Requirements()
    for name in names:
        GROUPS[name](result)
    return result
