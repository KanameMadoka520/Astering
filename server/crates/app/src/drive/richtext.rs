use super::*;
use lol_html::{Settings, element, rewrite_str};
use std::collections::BTreeSet;
use url::Url;

pub(super) struct Roots(Vec<Url>);

// Keep the raw path. Url normalizes ../ and percent-encoded dot segments,
// which must not turn a different URL in a stored document into a local file.
pub(super) fn image_source<'a>(source: &'a str, scheme: &str) -> Option<(&'a str, Option<Url>)> {
    if source.is_empty()
        || source.contains('\\')
        || source.chars().any(|c| c.is_control() || c.is_whitespace())
    {
        return None;
    }
    let path = source.split(['?', '#']).next()?;
    let (authority, url) = if let Some(authority) = path.strip_prefix("//") {
        (authority, Url::parse(&format!("{scheme}:{source}")).ok()?)
    } else if path.starts_with('/') {
        return Some((path, None));
    } else {
        let (protocol, authority) = path.split_once("://")?;
        if !protocol.eq_ignore_ascii_case("https") && !protocol.eq_ignore_ascii_case("http") {
            return None;
        }
        (authority, Url::parse(source).ok()?)
    };
    let host = authority.split('/').next()?;
    if host.is_empty()
        || host.contains('@')
        || !url.has_host()
        || !matches!(url.scheme(), "http" | "https")
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return None;
    }
    Some((&authority[host.len()..], Some(url)))
}

// Syntactic safety is independent of permission. External HTTP(S) text
// survives editing but only Roots::attachment can identify a local file.
pub(crate) fn safe_image_source(source: &str) -> bool {
    // Keep ordinary document-relative image names. They have no attachment
    // identity and their first path segment must not declare a scheme.
    if let Some(first) = source.split(['/', '?', '#']).next()
        && !first.is_empty()
        && !first.contains(':')
    {
        return !source.contains('\\')
            && !source.chars().any(|c| c.is_control() || c.is_whitespace());
    }
    image_source(source, "https").is_some()
}

/// Called after HTML sanitization, with the task row locked. An older editor
/// draft must not recreate references that a concurrent detach removed.
pub(crate) async fn current_images(
    app: &Application,
    db: &mut PgConnection,
    task: TaskId,
    source: String,
) -> Result<String> {
    if !source.contains("<img") || !source.contains("attachments/") {
        return Ok(source);
    }
    let available: BTreeSet<_> =
        sqlx::query_scalar::<_, i64>("SELECT id FROM task_attachments WHERE task_id=$1")
            .bind(task)
            .fetch_all(db)
            .await?
            .into_iter()
            .collect();
    app.0
        .drive
        .roots
        .filter(&source, task.0, |id| !available.contains(&id))
}

impl Roots {
    pub(super) fn new(public: &str, api: Option<&str>) -> std::result::Result<Self, &'static str> {
        let mut roots = Vec::new();
        for (i, s) in [Some(public), api.filter(|v| !v.is_empty())]
            .into_iter()
            .flatten()
            .enumerate()
        {
            let mut url = Url::parse(s).map_err(|_| "Invalid public address")?;
            if !matches!(url.scheme(), "http" | "https")
                || !url.has_host()
                || url.password().is_some()
                || !url.username().is_empty()
                || url.query().is_some()
                || url.fragment().is_some()
            {
                return Err("Invalid public address");
            }
            if i > 0 {
                let path = url.path().trim_end_matches('/').to_owned();
                if let Some(prefix) = path
                    .strip_suffix("/api/v2")
                    .or_else(|| path.strip_suffix("/api/v1"))
                {
                    url.set_path(prefix)
                }
            }
            roots.push(url);
        }
        Ok(Self(roots))
    }

    pub(super) fn attachment(&self, source: &str) -> Option<(i64, i64)> {
        // lol_html exposes the raw attribute. Old comments may have
        // character references in the path. Decode those exactly once,
        // without ever treating user input as tags or editing the source.
        let decoded;
        let source = if source.split('?').next()?.contains('&') {
            if source.contains(['<', '>']) {
                return None;
            }
            decoded = ammonia::Builder::empty().clean(source).to_string();
            &decoded
        } else {
            source
        };
        let (path, url) = image_source(source, self.0[0].scheme())?;
        let same = |path: &str| {
            let path = path.strip_suffix('/').unwrap_or(path);
            let path = path.strip_suffix("/preview").unwrap_or(path);
            let path = path
                .strip_prefix("/api/v1/")
                .or_else(|| path.strip_prefix("/api/v2/"))
                .unwrap_or_else(|| path.strip_prefix('/').unwrap_or(path));
            let (task, attachment) = path.strip_prefix("tasks/")?.split_once("/attachments/")?;
            if ![task, attachment]
                .iter()
                .all(|v| v.bytes().all(|c| c.is_ascii_digit()))
            {
                return None;
            }
            let pair = (task.parse().ok()?, attachment.parse().ok()?);
            (pair.0 > 0 && pair.1 > 0).then_some(pair)
        };
        if url.is_none()
            && let Some(local) = same(path)
        {
            return Some(local);
        }
        self.0.iter().find_map(|root| {
            if url
                .as_ref()
                .is_some_and(|url| root.origin() != url.origin())
            {
                return None;
            }
            path.strip_prefix(root.path().trim_end_matches('/'))
                .filter(|p| p.starts_with('/'))
                .and_then(same)
        })
    }

    #[cfg(test)]
    fn matches(&self, source: &str, task: i64, attachment: i64) -> bool {
        self.attachment(source) == Some((task, attachment))
    }

    pub(super) fn detach(&self, source: &str, task: i64, attachment: i64) -> Result<String> {
        self.filter(source, task, |id| id == attachment)
    }

    fn filter(
        &self,
        source: &str,
        task: i64,
        remove: impl Fn(i64) -> bool + Send + Sync,
    ) -> Result<String> {
        if !source.contains('<') {
            return Ok(source.into());
        }
        // Keep every other source byte, including external images and examples.
        rewrite_str(
            source,
            Settings {
                element_content_handlers: vec![element!("img", |el| {
                    let src = el
                        .get_attribute("data-src")
                        .filter(|s| !s.is_empty())
                        .or_else(|| el.get_attribute("src"));
                    if src
                        .as_deref()
                        .and_then(|s| self.attachment(s))
                        .is_some_and(|(owner, id)| owner == task && remove(id))
                    {
                        el.remove()
                    }
                    Ok(())
                })],
                ..Settings::default()
            },
        )
        .map_err(|_| Problem::invalid())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_remove_exact_local_image() {
        let roots = Roots::new(
            "https://example.test/a/",
            Some("https://api.example.test/b/api/v2"),
        )
        .unwrap();
        let source = r#"<p>note<img src='/tasks/7/attachments/3'><img data-src="https://api.example.test/b/api/v2/tasks/7/attachments/3/preview?size=lg"><a href='/tasks/7/attachments/3'>ref</a></p>"#;
        assert_eq!(
            roots.detach(source, 7, 3).unwrap(),
            "<p>note<a href='/tasks/7/attachments/3'>ref</a></p>"
        );
        for keep in [
            "https://unrelated.example/tasks/7/attachments/3",
            "//api.example.test/a/tasks/7/attachments/3",
            "https://example.test/b/tasks/7/attachments/3",
            "https://example.test:23/a/tasks/7/attachments/3",
            "https://@example.test/a/tasks/7/attachments/3",
            "https://example.test/a/other/../tasks/7/attachments/3",
            "https://example.test/a/other/%2e%2e/tasks/7/attachments/3",
            "/tasks/+7/attachments/3",
            "/tasks/7/attachments/3//",
            "/&amp;#x61;pi/v2/tasks/7/attachments/3",
            "/tasks/7/attachments/33",
            "/tasks/70/attachments/3",
            "data:image/png;base64,abc",
        ] {
            assert!(!roots.matches(keep, 7, 3))
        }
        for local in [
            "/&#x61;pi/v2/tasks/7/attachments/3",
            "/api/v1/tasks/7/attachments/3/preview/?size=md",
            "//api.example.test/b/api/v2/tasks/7/attachments/3",
            "https://example.test:443/a/tasks/7/attachments/3",
        ] {
            assert!(roots.matches(local, 7, 3))
        }
    }
}
