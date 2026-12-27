"""Blocked bot retirement, shared data retention and administrator handoff."""
from bots_contract import fresh, pair_servers, sql
from roundtrip import clients


def main():
    with pair_servers() as (db, _, old, rust):
        req, owner, other, *_ = clients(rust)
        admin = req('/user',who=other)['id']
        bid = req('/user/bots',dict(username=fresh()),status=201)['id']
        path = f'/user/bots/{bid}'
        team = req('/teams',{'name':'项目组'},who=other,status=201)['id']
        pid = req('/projects',{'title':'设计审查'},who=other,status=201)['id']
        sql(db,f"INSERT INTO team_members(team_id,user_id,admin,created) VALUES({team},{bid},true,now())")
        sql(db,f"UPDATE projects SET owner_id={bid} WHERE id={pid}")

        def state():
            return sql(db,f"""SELECT b.xmin,m.xmin,p.xmin,p.owner_id,m.admin
               FROM users b, team_members m, projects p
               WHERE b.id={bid} AND b.id=m.user_id AND m.team_id={team} AND p.id={pid}""")

        def blocked():
            before=state()
            assert before
            req(path,method='DELETE',status=409)
            assert state()==before
            assert req(path)['id']==bid

        req(path,method='DELETE',who=other,status=404)
        blocked()
        print('PASS foreign owner and bot-owned project',flush=True)
        sql(db,f'UPDATE projects SET owner_id={admin} WHERE id={pid}')
        sql(db,f'UPDATE users SET status=2 WHERE id={admin}')
        blocked()
        print('PASS suspended user cannot take over',flush=True)
        sql(db,f"UPDATE users SET status=0,deletion_scheduled_at=now()+interval '2 days' WHERE id={admin}")
        blocked()
        print('PASS account awaiting retirement cannot take over',flush=True)
        sql(db,f'UPDATE users SET deletion_scheduled_at=NULL WHERE id={admin}')
        req(path,method='DELETE',status=204)
        assert not state()
        for host in old,rust:
            read, _, admin_session, *_=clients(host)
            read(path,status=404)
            assert read(f'/projects/{pid}',who=admin_session)['owner']['id']==admin
            members=read(f'/teams/{team}',who=admin_session)['members']
            assert len(members)==1 and members[0]['admin'] and members[0]['id']==admin
        print('PASS old and new servers see one remaining administrator and original project',flush=True)


if __name__=='__main__':
    main()
