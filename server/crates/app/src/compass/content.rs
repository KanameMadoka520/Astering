use super::*;
use lol_html::{Settings, element, rewrite_str};
use std::{
    borrow::Cow,
    collections::{BTreeSet, HashMap, HashSet},
};
use tokio::sync::Semaphore;

const LIMIT: Problem = Problem::Request(
    StatusCode::BAD_REQUEST,
    20105,
    "A writing can contain at most 100 distinct images.",
);
static SLOTS: Semaphore = Semaphore::const_new(2);

pub(super) struct Clean {
    pub html: String,
    pub ids: Vec<i64>,
    pub excerpt: String,
}

fn positive(v: &str, max: usize) -> bool {
    !v.is_empty() && v.len() <= max && !v.starts_with('0') && v.bytes().all(|c| c.is_ascii_digit())
}

fn clean(raw: &str, images: bool) -> Result<Clean> {
    let mut tags:HashSet<&str>="p br strong em b i u s del blockquote ul ol li h1 h2 h3 h4 h5 h6 pre code a hr sub sup mark table thead tbody tr th td".split_whitespace().collect();
    let cells = HashSet::from(["colspan", "rowspan"]);
    let mut attrs = HashMap::from([
        ("a", HashSet::from(["href"])),
        ("td", cells.clone()),
        ("th", cells),
    ]);
    if images {
        tags.insert("img");
        attrs.insert(
            "img",
            HashSet::from(["data-compass-image", "alt", "title", "width", "height"]),
        );
    }
    let html = ammonia::Builder::new()
        .tags(tags)
        .generic_attributes(HashSet::new())
        .tag_attributes(attrs)
        .url_schemes(HashSet::from(["https", "http", "mailto"]))
        .link_rel(Some("nofollow noopener noreferrer"))
        .attribute_filter(|_, name, value| match name {
            "colspan" | "rowspan" if !positive(value, 3) => None,
            "width" | "height" if !positive(value, 5) => None,
            "data-compass-image" if !positive(value, 19) => None,
            "alt" | "title" => Some(Cow::Owned(value.chars().take(500).collect())),
            _ => Some(Cow::Borrowed(value)),
        })
        .clean(raw)
        .to_string();
    let mut ids = BTreeSet::new();
    let html = if images && html.contains("<img") {
        rewrite_str(
            &html,
            Settings {
                element_content_handlers: vec![element!("img", |el| {
                    if let Some(id) = el
                        .get_attribute("data-compass-image")
                        .and_then(|v| v.parse::<i64>().ok())
                        .filter(|v| *v > 0)
                    {
                        ids.insert(id);
                        if ids.len() > 100 {
                            return Err("too many images".into());
                        }
                    } else {
                        el.remove()
                    }
                    Ok(())
                })],
                ..Settings::default()
            },
        )
        .map_err(|_| LIMIT)?
    } else {
        html
    };
    if html.len() > if images { 2097152 } else { 65536 } {
        return Err(invalid("Writing exceeds the supported size."));
    }
    let excerpt = if images {
        let plain = ammonia::Builder::empty()
            .clean(&html)
            .to_string()
            .replace("&lt;", "<")
            .replace("&gt;", ">")
            .replace("&nbsp;", " ")
            .replace("&amp;", "&");
        let mut out = String::new();
        let mut pending = false;
        for c in plain.chars() {
            if c.is_whitespace() {
                pending = !out.is_empty();
                continue;
            }
            if pending {
                out.push(' ');
                pending = false
            }
            out.push(c);
            if out.len() >= 1440 {
                break;
            }
        }
        out.chars().take(360).collect()
    } else {
        String::new()
    };
    Ok(Clean {
        html,
        ids: ids.into_iter().collect(),
        excerpt,
    })
}

pub(super) async fn sanitize(raw: String, images: bool) -> Result<Clean> {
    if raw.len() > if images { 2097152 } else { 65536 } || raw.contains('\0') {
        return Err(invalid("Writing exceeds the supported size."));
    }
    let permit = SLOTS.acquire().await.map_err(|_| Problem::invalid())?;
    tokio::task::spawn_blocking(move || {
        let _slot = permit;
        clean(&raw, images)
    })
    .await
    .map_err(|_| Problem::invalid())?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_mounted_images_no_foreign_urls_or_executable_attributes() {
        let doc=clean(r#"<p>甲 &amp; 乙</p><img data-compass-image="3" onload="bad" src="/file" width="100"><img data-compass-image="2"><img data-compass-image="3"><img src="https://else.test"><script>bad</script>"#,true).unwrap();
        assert_eq!(doc.ids, vec![2, 3]);
        assert_eq!(doc.excerpt, "甲 & 乙");
        assert!(
            !doc.html.contains("src=")
                && !doc.html.contains("bad")
                && !doc.html.contains("else.test")
        );
        assert!(!clean(&doc.html, false).unwrap().html.contains("<img"));
        assert_eq!(doc.html, clean(&doc.html, true).unwrap().html);
    }
    #[test]
    fn image_bound_is_on_unique_valid_ids() {
        let raw = (1..=101)
            .map(|id| format!("<img data-compass-image=\"{id}\">"))
            .collect::<String>();
        assert!(clean(&raw, true).is_err());
        assert_eq!(
            clean(
                "<img data-compass-image='01'><img data-compass-image='9223372036854775808'>",
                true
            )
            .unwrap()
            .ids
            .len(),
            0
        );
    }
}
