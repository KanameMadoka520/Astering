//! Markdown is a wire format. Persist editor HTML, including explicit checklist
//! states and resolved mentions. The caller still applies its HTML allowlist.
#![forbid(unsafe_code)]
pub mod changed;
mod gfm;
use htmd::{
    HtmlToMarkdown,
    element_handler::{Element, Handlers},
    options::{BulletListMarker, NestingDepthLimit, Options},
};
use pulldown_cmark::{Event, Options as Features, Parser, Tag, TagEnd, TextMergeStream};
use pulldown_cmark_escape::escape_html;
use regex::Regex;
use std::{
    collections::{BTreeMap, BTreeSet},
    io::{self, ErrorKind},
    sync::LazyLock,
};

const MAX: usize = 1_000_000;
const DEPTH: usize = 64;
fn invalid() -> io::Error {
    io::Error::from(ErrorKind::InvalidData)
}
fn check(text: &str) -> io::Result<()> {
    if text.len() > MAX || text.contains('\0') {
        return Err(invalid());
    }
    Ok(())
}

pub fn markdown(input: &str) -> io::Result<String> {
    check(input)?;
    if input.is_empty() {
        return Ok(String::new());
    }
    let converter = gfm::configure(HtmlToMarkdown::builder())
        .options(Options {
            nesting_depth_limit: NestingDepthLimit::Error(DEPTH),
            bullet_list_marker: BulletListMarker::Dash,
            ul_bullet_spacing: 1,
            ol_number_spacing: 1,
            bare_pre_as_code_block: true,
            ..Options::default()
        })
        .skip_tags(vec![
            "script", "style", "iframe", "input", "svg", "object", "template",
        ])
        .add_handler(vec!["mention-user"], |h: &dyn Handlers, e: &Element| {
            if let Some(name) = e.node.attr("data-id").filter(|n| {
                !n.is_empty()
                    && n.chars()
                        .all(|c| c.is_alphanumeric() || matches!(c, '_' | '.' | '-'))
            }) {
                return Some(format!("@{name}").into());
            }
            h.fallback(e)
        })
        .add_handler(
            vec!["del", "s", "strike"],
            |h: &dyn Handlers, e: &Element| {
                let text = h.walk_children_content(e.node, htmd::element_handler::Context::INLINE);
                (!text.is_empty()).then(|| format!("~~{text}~~").into())
            },
        )
        .add_handler(vec!["p", "div"], |h: &dyn Handlers, e: &Element| {
            if e.node
                .parent()
                .is_some_and(|p| p.attr("data-type").as_deref() == Some("taskItem"))
            {
                let text = h.walk_children_content(e.node, e.context);
                let paragraph = e
                    .node
                    .prev_sibling()
                    .is_some_and(|s| s.tag_name() == Some("p"));
                return Some(
                    format!(
                        "{}{}",
                        if paragraph { "\n\n" } else { "" },
                        text.trim_matches('\n')
                    )
                    .into(),
                );
            }
            h.fallback(e)
        })
        .add_handler(vec!["li"], |h: &dyn Handlers, e: &Element| {
            let mut result = h.fallback(e)?;
            if e.node.attr("data-type").as_deref() == Some("taskItem") {
                let n = result.content.trim_end_matches('\n').len();
                result.content.truncate(n);
                let at = if result.content.starts_with("\n- ") {
                    3
                } else {
                    usize::from(result.content.starts_with('\n'))
                };
                let checked = e.node.attr("data-checked").as_deref() == Some("true");
                result
                    .content
                    .insert_str(at, if checked { "[x] " } else { "[ ] " });
            }
            Some(result)
        })
        .build();
    let result = converter.convert(input)?;
    check(&result)?;
    Ok(result.trim().to_owned())
}

static MENTION: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"@[\p{L}\p{N}_](?:[\p{L}\p{N}._-]*[\p{L}\p{N}_])?")
        .expect("constant mention pattern")
});
fn mentions(text: &str) -> impl Iterator<Item = regex::Match<'_>> {
    MENTION.find_iter(text).filter(|m| {
        !text[..m.start()]
            .chars()
            .next_back()
            .is_some_and(|c| c == '_' || c.is_alphanumeric())
    })
}

/// Candidate names may include text in code spans. Only ordinary inline text
/// is eligible for substitution. One bounded lookup covers the entire request.
pub fn collect_names(text: &str, names: &mut BTreeSet<String>) -> io::Result<()> {
    check(text)?;
    for found in mentions(text) {
        let username = &found.as_str()[1..];
        if username.len() <= 1024 {
            names.insert(username.to_string());
            if names.len() > 256 {
                return Err(invalid());
            }
        }
    }
    Ok(())
}
fn with_names<'a>(
    text: pulldown_cmark::CowStr<'a>,
    names: &BTreeMap<String, String>,
    limit: &mut usize,
) -> io::Result<Event<'a>> {
    let mut result = String::new();
    let mut offset = 0;
    for m in mentions(&text) {
        let username = &m.as_str()[1..];
        let Some(display) = names.get(username) else {
            continue;
        };
        let label = if display.is_empty() {
            username
        } else {
            display
        };
        *limit = limit
            .checked_sub(64 + username.len() + label.len() * 2)
            .ok_or_else(invalid)?;
        escape_html(&mut result, &text[offset..m.start()]).expect("string writer");
        result.push_str("<mention-user data-id=\"");
        escape_html(&mut result, username).expect("string writer");
        result.push_str("\" data-label=\"");
        escape_html(&mut result, label).expect("string writer");
        result.push_str("\">@");
        escape_html(&mut result, label).expect("string writer");
        result.push_str("</mention-user>");
        offset = m.end();
    }
    if offset == 0 {
        return Ok(Event::Text(text));
    }
    escape_html(&mut result, &text[offset..]).expect("string writer");
    Ok(Event::InlineHtml(result.into()))
}
#[derive(Default)]
struct Item {
    start: usize,
    checked: bool,
    paragraph: bool,
}
struct List {
    start: usize,
    tag: Option<u64>,
    tasks: bool,
    item: Item,
}
impl List {
    fn close_inline(&mut self, out: &mut Vec<Event<'_>>) {
        if std::mem::take(&mut self.item.paragraph) {
            out.push(Event::Html("</p>".into()))
        }
    }
    fn marker(&mut self, out: &mut [Event<'_>], checked: bool) {
        if !self.tasks {
            out[self.start] = Event::Html(match self.tag {
                Some(1) => "<ol data-type=\"taskList\">\n".into(),
                Some(n) => format!("<ol start=\"{n}\" data-type=\"taskList\">\n").into(),
                None => "<ul data-type=\"taskList\">\n".into(),
            });
            self.tasks = true;
        }
        let item = &mut self.item;
        item.checked = true;
        item.paragraph = out.len() == item.start + 1;
        let p = if item.paragraph { "<p>" } else { "" };
        out[item.start] = Event::Html(
            format!("<li data-type=\"taskItem\" data-checked=\"{checked}\">{p}").into(),
        );
    }
}

pub fn html(input: &str, names: &BTreeMap<String, String>) -> io::Result<String> {
    check(input)?;
    let features = Features::ENABLE_STRIKETHROUGH
        | Features::ENABLE_TABLES
        | Features::ENABLE_TASKLISTS
        | Features::ENABLE_GFM;
    let mut events = Vec::new();
    let mut lists: Vec<List> = Vec::new();
    let (mut depth, mut literal, mut room) = (0usize, 0usize, MAX);
    for event in TextMergeStream::new(Parser::new_ext(input, features)) {
        if events.len() >= 200_000 {
            return Err(invalid());
        }
        if matches!(event, Event::Start(_)) {
            depth += 1;
            if depth > DEPTH {
                return Err(invalid());
            }
        }
        if matches!(event, Event::End(_)) {
            depth = depth.checked_sub(1).ok_or_else(invalid)?
        }
        match event {
            // Inline HTML is inert, as in the .81 GFM renderer. Generated
            // mention and checklist nodes are the only injected elements.
            Event::Html(_) | Event::InlineHtml(_) => continue,
            Event::Start(Tag::CodeBlock(_) | Tag::Link { .. } | Tag::Image { .. }) => literal += 1,
            Event::End(TagEnd::CodeBlock | TagEnd::Link | TagEnd::Image) => literal -= 1,
            Event::Start(Tag::List(tag)) => {
                if let Some(parent) = lists.last_mut() {
                    parent.close_inline(&mut events)
                }
                lists.push(List {
                    start: events.len(),
                    tag,
                    tasks: false,
                    item: Item::default(),
                });
            }
            Event::End(TagEnd::List(_)) => {
                let list = lists.pop().ok_or_else(invalid)?;
                if list.tasks {
                    events.push(Event::Html(
                        if list.tag.is_some() {
                            "</ol>\n"
                        } else {
                            "</ul>\n"
                        }
                        .into(),
                    ));
                    continue;
                }
            }
            Event::Start(Tag::Item) => {
                lists.last_mut().ok_or_else(invalid)?.item = Item {
                    start: events.len(),
                    ..Item::default()
                }
            }
            Event::TaskListMarker(checked) => {
                lists
                    .last_mut()
                    .ok_or_else(invalid)?
                    .marker(&mut events, checked);
                continue;
            }
            Event::End(TagEnd::Item) => {
                let list = lists.last_mut().ok_or_else(invalid)?;
                list.close_inline(&mut events);
                if list.item.checked {
                    events.push(Event::Html("</li>\n".into()));
                    continue;
                }
            }
            Event::Text(text) if literal == 0 && !names.is_empty() && text.contains('@') => {
                events.push(with_names(text, names, &mut room)?);
                continue;
            }
            _ => {}
        }
        events.push(event);
    }
    // A reference definition can be expanded many times. Stop the writer
    // at the actual byte limit instead of allocating the expanded document.
    struct Bounded(Vec<u8>);
    impl io::Write for Bounded {
        fn write(&mut self, data: &[u8]) -> io::Result<usize> {
            if data.len() > MAX - self.0.len() {
                return Err(invalid());
            }
            self.0.extend_from_slice(data);
            Ok(data.len())
        }
        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }
    let mut result = Bounded(Vec::new());
    pulldown_cmark::html::write_html_io(&mut result, events.into_iter())?;
    let result = String::from_utf8(result.0).map_err(|_| invalid())?;
    Ok(result.trim().to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn tiptap_markers() {
        for text in [
            "- [x] 起步\n- [ ] 校准",
            "- [x] 外层\n  - [ ] 内层",
            "- [x] **粗**\n- 普通",
        ] {
            let html = html(text, &Default::default()).unwrap();
            assert!(
                html.contains("data-type=\"taskItem\" data-checked=\"true\"><p>"),
                "{html}"
            );
            assert!(html.contains("<ul data-type=\"taskList\">"));
            assert!(!html.contains("<input"));
            assert_eq!(markdown(&html).unwrap(), text, "{html}");
        }
        let stored = r#"<ul data-type="taskList"><li data-type="taskItem" data-checked="true"><label><input type="checkbox"><span></span></label><div><p>起步</p></div></li></ul>"#;
        assert_eq!(markdown(stored).unwrap(), "- [x] 起步");
    }
    #[test]
    fn mentions_in_prose_only() {
        let text =
            "@reader. a@reader 甲@reader @Reader `@reader` [@reader](https://a.test) @空白 @nobody";
        let names = BTreeMap::from([
            ("reader".to_owned(), "x\"><img onerror=evil>".to_owned()),
            ("空白".to_owned(), String::new()),
        ]);
        let rendered = html(text, &names).unwrap();
        assert_eq!(rendered.matches("<mention-user ").count(), 2, "{rendered}");
        assert!(!rendered.contains("<img"));
        assert_eq!(markdown(&rendered).unwrap(), text);
        assert_eq!(
            markdown(r#"<p><mention-user data-id="reader"></mention-user> hello</p>"#).unwrap(),
            "@reader hello"
        );
        assert_eq!(html("<u>raw</u>", &names).unwrap(), "<p>raw</p>");
        assert_eq!(html("<p>旧</p>", &names).unwrap(), "");
    }
    #[test]
    fn rejects_large_expansions() {
        let input = "- [x] text\n".repeat(19_000);
        assert!(html(&input, &Default::default()).is_err());
        assert!(markdown(&"<div>".repeat(100)).is_err());
        assert!(html(&"> ".repeat(80), &Default::default()).is_err());
    }
    #[test]
    fn basic_gfm() {
        for text in [
            "# 主题\n\n正文 **粗** *斜* ~~删~~",
            "软 换行",
            "1. 甲\n2. 乙",
            "> 引用",
            "```rs\nlet a = 1;\n```",
        ] {
            let result = html(text, &Default::default()).unwrap();
            assert_eq!(markdown(&result).unwrap(), text, "{result}");
        }
    }
}
