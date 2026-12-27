use super::{
    fields::{Entry, Person},
    *,
};
use ldap3::{
    Ldap, LdapConnAsync, LdapConnSettings, Scope, SearchOptions,
    adapters::{Adapter, EntriesOnly, PagedResults},
};

struct Connection {
    client: Ldap,
    task: tokio::task::JoinHandle<()>,
}
impl Drop for Connection {
    fn drop(&mut self) {
        self.task.abort();
    }
}
impl Directory {
    async fn bind_service(&self, client: &mut Ldap) -> Outcome<()> {
        client
            .simple_bind(&self.settings.bind, &self.settings.password)
            .await
            .map_err(|_| UNAVAILABLE)?
            .success()
            .map_err(|_| UNAVAILABLE)?;
        Ok(())
    }
    async fn connect(&self) -> Outcome<Connection> {
        let mut options = LdapConnSettings::new().set_conn_timeout(Duration::from_secs(4));
        if let Some(tls) = &self.tls {
            options = options.set_config(tls.current()?);
        }
        let (driver, client) = LdapConnAsync::with_settings(options, &self.url)
            .await
            .map_err(|_| UNAVAILABLE)?;
        let task = tokio::spawn(async move {
            let _ = driver.drive().await;
        });
        let mut connection = Connection { client, task };
        self.bind_service(&mut connection.client).await?;
        Ok(connection)
    }

    pub(super) async fn probe(&self) -> Outcome<()> {
        let mut connection = self.connect().await?;
        let _ = connection.client.unbind().await;
        Ok(())
    }

    pub(super) async fn lookup(&self, user: &str, password: &str) -> Outcome<Option<Person>> {
        let mut connection = self.connect().await?;
        let client = &mut connection.client;
        let s = &self.settings;
        let filter = s.user_query(user);
        let attrs = [&s.username, &s.email, &s.display, &s.id, &s.avatar]
            .into_iter()
            .filter(|v| !v.is_empty())
            .map(String::as_str)
            .collect::<Vec<_>>();
        let result = client
            .with_search_options(SearchOptions::new().timelimit(5).sizelimit(2))
            .search(&s.base, Scope::Subtree, &filter, attrs)
            .await
            .map_err(|_| UNAVAILABLE)?;
        // Do not chase referrals. Size-limited or otherwise incomplete
        // directory results cannot establish a unique external identity.
        let (mut entries, status) = result.success().map_err(|_| UNAVAILABLE)?;
        if !status.refs.is_empty() || entries.len() > 1 {
            return Err(UNAVAILABLE);
        }
        let Some(entry) = entries.pop() else {
            return Ok(None);
        };
        let entry = Entry::from(entry)?;
        let dn = entry.dn();
        match client
            .simple_bind(dn, password)
            .await
            .map_err(|_| UNAVAILABLE)?
            .rc
        {
            0 => {}
            49 => return Ok(None),
            _ => return Err(UNAVAILABLE),
        }
        let mut person = entry.person(s)?;
        if s.group_sync {
            if s.service_groups {
                self.bind_service(client).await?
            }
            self.groups(client, dn, &mut person).await?;
        }
        let _ = client.unbind().await;
        Ok(Some(person))
    }

    async fn groups(&self, client: &mut Ldap, dn: &str, person: &mut Person) -> Outcome<()> {
        let s = &self.settings;
        let (filter, personal) = s.group_query(dn, &person.username);
        let mut fields = vec!["cn", "description"];
        if !personal {
            fields.push(&s.member)
        }
        if !s.id.is_empty() {
            fields.push(&s.id)
        }
        let adapters: Vec<Box<dyn Adapter<_, _>>> = vec![
            Box::new(EntriesOnly::new()),
            Box::new(PagedResults::new(500)),
        ];
        let mut stream = client
            .with_search_options(SearchOptions::new().timelimit(6))
            .streaming_search_with(adapters, &s.base, Scope::Subtree, &filter, fields)
            .await
            .map_err(|_| UNAVAILABLE)?;
        let mut bytes = 0usize;
        while let Some(row) = stream.next().await.map_err(|_| UNAVAILABLE)? {
            let entry = Entry::from(row)?;
            if let Some(group) = entry.group(s, &person.username, dn, personal)? {
                bytes +=
                    group.id.len() + group.dn.len() + group.name.len() + group.description.len();
                if person.groups.len() >= 10_000 || bytes > 8 * 1024 * 1024 {
                    return Err(UNAVAILABLE);
                }
                person.groups.push(group)
            }
        }
        let status = stream.finish().await.success().map_err(|_| UNAVAILABLE)?;
        if !status.refs.is_empty() {
            return Err(UNAVAILABLE);
        }
        Ok(())
    }
}
