"""Reviewed per-suite observations. A generated HTTP coverage report alone is insufficient.

The mapping is static. Do not generate expected outcomes from the run being
checked. A group can depend on an older suite without signing off all of it.
"""
from dataclasses import dataclass, field


@dataclass
class Requirements:
    anonymous: dict[int,int] = field(default_factory=dict)
    anonymous_suite: dict[int,str] = field(default_factory=dict)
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
    r.signed('routine_guard',{278:[200,401,403,409,422]},engines=('rust',))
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


def work_items(r):
    """Project scope, task mutations and dependencies, entry points and attachments."""
    r.signed('projects_contract',{
        152:[200,422],153:[201,400,412,422],154:[200,422],155:[200,422],156:[204,403],
        157:[200,401,403],158:[200,304,403,412,422],159:[200,403],161:[201,403],
        165:[200,403],166:[200,304,401,403,404],168:[200,400,403],169:[201,403,422],
    })
    r.require('projects_contract',[157],404,engines=('old',))
    r.local('projects_contract',[158,161],409)
    # Registration and link exchange are public endpoints. These are the
    # expected anonymous responses to the invalid or missing credentials.
    r.anonymous.update({219:400,221:404})
    r.signed('entry_contract',{
        219:[201,400,404,422],220:[200,401],221:[200,400,403,404,412,422],
    })
    r.local('entry_contract',[219],500)
    r.local('entry_contract',[220],403)
    r.signed('tasks_contract',{
        174:[200,401,403,422],175:[201,400,401,403,422,500],176:[201,400,401,403,422,500],
        177:[200,304,307,401,403,422],240:[200,401,422],241:[200,400,401,403,404,422,500],
        242:[200,400,401,422],244:[204,401,403,500],245:[200,304,401,403,404,422],
        246:[200,304,401,403,422,500],247:[200,401,403,422,500],263:[201,401,403,500],
        269:[200,401,500],
    })
    r.require('tasks_contract',[269],403,engines=('old',))
    r.local('tasks_contract',[177,244,245,246,247,263],400)
    r.local('tasks_contract',[244,246,263],409)
    r.local('tasks_contention',[244],204)
    r.require('tasks_contention',[244],500,engines=('old',))
    r.require('recurrence_wire',[246],422)
    r.require('recurrence_wire',[246],304)
    r.require('recurrence_wire',[246],200)
    r.signed('task_links_contract',{
        248:[200,401,403],249:[201,400,401,403,404,422,500],
        250:[200,401,403,422,500],251:[204,401,403,500],
        270:[201,400,401,403,404,409,422,500],271:[204,401,403,404,500],
    })
    r.local('task_links_contract',[248,250,251],400)
    r.signed('task_attachments',{
        252:[200,401,422],253:[201,401,403,422],254:[204,401,403,422],
        255:[200,206,304,401,403,404,416,422],256:[200,304,401,403,404,422],
    })
    r.local('task_attachments',[253,254,255,256],400)
    r.require('attachment_references',[254],403)
    r.require('attachment_references',[254],500)
    r.require('attachment_references',[254],204)
    r.require('attachment_references',[255],404)
    r.require('attachment_references',[245],304)
    r.local('attachment_references',[157],304)


def assistant(r):
    """Private conversation history, control, sharing and local speech."""
    # The stream deliberately stays open. Use the dedicated anonymous
    # stream check instead of the bounded response-body matrix.
    r.anonymous_suite[36]='chat_contract'
    r.signed('conversations',{
        24:[200,403,422],25:[201,403,409],26:[204,403,404],
        27:[200],28:[201],29:[204,404],30:[200,404],31:[201],32:[201,404],
        33:[204],34:[200,404],36:[200,404],37:[200,404],38:[201],40:[201,404],
        41:[200,404,409],44:[201,404],45:[201],47:[200],48:[200],49:[200,409],51:[200],
        53:[200],54:[200,400,409],55:[200],57:[200],58:[200],59:[200,400,409],60:[200],
    })
    for code, ids in {
        201:[28,31,32,40], 200:[27,30,34,36,37,55],204:[29,33],304:[34],
        400:[40,45],401:[34,36],404:[29,31,32,33,34,36,37,38,45],409:[41],
        422:[27,30,31,37,40,45,55],
    }.items():
        r.require('chat_contract',ids,code)
    r.signed('agent_lifecycle',{
        35:[201,400,404],39:[201,400,404,409,422],42:[201,404,409,422],
        43:[201,404,409],56:[200,409,422],
    })
    r.require('agent_lifecycle',[44],201)
    r.require('agent_lifecycle',[44],404)
    r.local('agent_lifecycle',[56],400)
    r.require('conversations',[35,39,42,43],404)
    r.signed('voice_corpus',{50:[200,400],52:[200]})
    r.require('agent_shapes',[25,28,32,35,38,39,40,41,42,43,45,49,50,52,54,56,58,59],422)
    r.require('agent_shapes',[24,25,26,27,28,47,48,49,50,51,53,55,57,58,60],403,engines=('old',))
    r.require('agent_shapes',[24,27,28,47,48,49,50,51,53,55,57,58,60],401)


def imports(r):
    """Four file formats, statuses, and local creation of OAuth login URLs."""
    remote=(114,116,121,123,124,126)
    # The unconfigured generic read matrix cannot expose these routes.
    for i in remote:
        r.anonymous_suite[i]='import_contract'
    r.signed('import_contract',{
        110:[200,401],111:[200,400,401],112:[200,400,401],113:[200,401],
        118:[200,401],119:[200,401],120:[200,401],127:[200,400,401],128:[200,401],
        129:[200,401],130:[200,401],**{i:[200,401,404] for i in remote},
    })
    r.require('import_contract',[111,113,117,118,119,120,127,128,129,130],403,engines=('old',))
    r.require('import_contract',[110,112],422,engines=('old',))
    r.local('import_contract',[110,119,129],400)
    r.local('import_contract',[111],422)
    r.local('import_contract',[129],412)
    # These four providers have no positive sign-off without an authorized
    # upstream. Still require the denied and busy states of the normal build.
    for code in (400,401,404,422):
        r.require('import_contract',[115,122,125],code)
    for code in (400,401,412):
        r.require('import_contract',[117],code)


def native_modules(r):
    """Native operations require affirmative Astering tests, never a hidden .81 response."""
    administrative = list(range(1,15))
    timers = [160,243,*range(290,297)]
    for index in (*administrative, *timers, 100):
        r.anonymous_suite[index]='feature_gates_contract'
    r.anonymous[100]=404
    r.require('feature_gates_contract',administrative+timers,404)
    r.require('feature_gates_contract',[100],400)
    r.local('management_contract',administrative,401)
    r.local('management_contract',administrative,404)
    r.signed('management_contract',{
        1:[200],2:[201,422],3:[204],4:[200],5:[200],6:[200,403,409],7:[200],
        8:[200],9:[201],10:[204,403,409,503],11:[200,403],12:[200,403,500],
        13:[200,403,412],14:[200,403,422],100:[200,404],
    }, engines=('rust',))
    r.local('time_contract',timers,401)
    r.signed('time_contract',{
        160:[200],243:[200],290:[200,400],291:[201,400,403,500],
        292:[200,403,404,412],293:[204,403,404],294:[200,403,404],
        295:[200,400,403,409,412],296:[200,400,403,412],
    },engines=('rust',))
    r.require('time_contract',[294],404,engines=('old',))
    r.require('time_contract',[292],404,engines=('old',))


def model_upstreams(r):
    # The .81 comparison is anonymous. A Rust HTTP server uses explicit
    # account-scoped TLS routes and disposable services for positive calls.
    r.signed('private_models',{
        23:[200,400,401,409],46:[200,401,422,502],
        61:[200,401,404],62:[200,400,401,409],
    },engines=('rust',))


def local_import(r):
    # The import worker must commit its graph and drop temporary sessions.
    r.signed('private_planka',{117:[200,400,401,412]},engines=('rust',))


def production_library(r):
    # Keep ordinary CLI checks and successes in the independently linked
    # library host disjoint. Both engines have to reject unauthorised use.
    for i in [65,66,67,167]:
        r.anonymous_suite[i]='backdrop_contract'
    for i in [115,122,125]:
        r.anonymous_suite[i]='import_contract'
    r.require('backdrop_contract',[167],403)
    r.local('backdrop_contract',[65,66,67],422)
    r.require('import_contract',[115,122,125],400)
    r.signed('provider_contract',{
        65:[200,304,401,404,502],66:[200,304,401],67:[200,401,503],
        115:[200,400,401],122:[200,400,401],125:[200,400,401],
        167:[200,401,403,412,502],
    },engines=('embedded',))


GROUPS={'providers':production_library,'planka':local_import,'models':model_upstreams,'modules':native_modules,'content':content,'workspace':workspace,'work-items':work_items,'assistant':assistant,'imports':imports}


def requirements(names):
    result=Requirements()
    for name in names:
        GROUPS[name](result)
    return result
