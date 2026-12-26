use super::*;
use lol_html::{Settings, element, rewrite_str};
use url::Url;

pub(super) struct Roots(Vec<Url>);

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
        if source.contains('\\') || source.is_empty() || source.chars().any(|c| c.is_control()) {
            return None;
        }
        let relative = source.starts_with('/') && !source.starts_with("//");
        if !relative && !source.starts_with("//") && Url::parse(source).is_err() {
            return None;
        }
        let url = self.0[0].join(source).ok()?;
        if !url.username().is_empty() || url.password().is_some() {
            return None;
        }
        let path = url.path();
        let same = |path: &str| {
            let path = path.trim_end_matches('/');
            let path = path.strip_suffix("/preview").unwrap_or(path);
            let path = path
                .strip_prefix("/api/v1/")
                .or_else(|| path.strip_prefix("/api/v2/"))
                .unwrap_or_else(|| path.strip_prefix('/').unwrap_or(path));
            let (task, attachment) = path.strip_prefix("tasks/")?.split_once("/attachments/")?;
            let pair = (task.parse().ok()?, attachment.parse().ok()?);
            (pair.0 > 0 && pair.1 > 0).then_some(pair)
        };
        if relative && let Some(local) = same(path) {
            return Some(local);
        }
        self.0.iter().find_map(|root| {
            if !relative && root.origin() != url.origin() {
                return None;
            }
            path.strip_prefix(root.path().trim_end_matches('/'))
                .filter(|p| p.starts_with('/'))
                .and_then(same)
        })
    }

    fn matches(&self, source: &str, task: i64, attachment: i64) -> bool {
        self.attachment(source) == Some((task, attachment))
    }

    pub(super) fn detach(&self, source: &str, task: i64, attachment: i64) -> Result<String> {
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
                        .is_some_and(|s| self.matches(s, task, attachment))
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
            "/tasks/7/attachments/33",
            "/tasks/70/attachments/3",
            "data:image/png;base64,abc",
        ] {
            assert!(!roots.matches(keep, 7, 3))
        }
    }
}
