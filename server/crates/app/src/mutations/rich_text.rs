//! .81 uses TipTap taskItems. The <li> carries the state. Never trust a
//! submitted form control to render or change an item on another user's page.
use std::borrow::Cow;

pub(crate) fn checklists() -> ammonia::Builder<'static> {
    let mut rules = ammonia::Builder::default();
    rules
        .add_tag_attributes("th", ["style"])
        .add_tag_attributes("td", ["style"])
        .add_tag_attributes("code", ["class"])
        .add_tag_attributes("img", ["data-src"])
        .add_tag_attributes("ul", ["data-type"])
        .add_tag_attributes("ol", ["data-type"])
        .add_tag_attributes("li", ["data-type", "data-checked", "data-task-id"])
        .attribute_filter(|tag, name, value| {
            if matches!(tag, "th" | "td") && name == "style" {
                // Markdown tables generate a single alignment. Reconstruct
                // one constant, never retain an inline user style sheet.
                let safe = match value.trim().trim_end_matches(';').trim() {
                    "text-align:left" | "text-align: left" => "text-align:left",
                    "text-align:center" | "text-align: center" => "text-align:center",
                    "text-align:right" | "text-align: right" => "text-align:right",
                    _ => return None,
                };
                return Some(Cow::Borrowed(safe));
            }
            let valid = match (tag, name) {
                // Older TipTap images use a placeholder in src and the
                // original in data-src. Ammonia only URL-checks src.
                ("img", "src") if value == "#" => true,
                ("img", "src" | "data-src") => crate::drive::safe_image_source(value),
                ("code", "class") => value.strip_prefix("language-").is_some_and(|lang| {
                    (1..=64).contains(&lang.len())
                        && lang.bytes().all(|c| {
                            c.is_ascii_alphanumeric()
                                || matches!(c, b'-' | b'_' | b'.' | b'+' | b'#')
                        })
                }),
                ("ul" | "ol", "data-type") => value == "taskList",
                ("li", "data-type") => value == "taskItem",
                ("li", "data-checked") => matches!(value, "true" | "false"),
                // Existing nanoid(8) and new UUID identifiers are both valid.
                ("li", "data-task-id") => {
                    (1..=64).contains(&value.len())
                        && value
                            .bytes()
                            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
                }
                _ => true,
            };
            valid.then_some(Cow::Borrowed(value))
        });
    rules
}

#[cfg(test)]
mod tests {
    use super::super::clean;

    #[tokio::test]
    async fn lazy_images_are_checked_like_visible_sources() {
        let valid = r##"<img data-src="/api/v1/tasks/9/attachments/5" src="#" alt="保留"><img data-src="https://else.invalid/image"><img src="photos/old.png">"##;
        assert_eq!(clean(valid.into()).await.unwrap(), valid);
        for unsafe_url in [
            "",
            " javascript:void(0)",
            "&#x6a;avascript:void(0)",
            "\u{00a0}https://else.invalid/image",
            "https:\n//else.invalid/image",
            "https://example.invalid\\path",
            "https://guest@example.invalid/image",
            "//guest@example.invalid/image",
            "https:///tasks/7/attachments/3",
            "data:image/svg+xml,test",
            "file:///example",
        ] {
            let body = format!(r#"<img data-src="{unsafe_url}" src="{unsafe_url}" onerror="bad">"#);
            assert_eq!(clean(body).await.unwrap(), "<img>");
        }
    }

    #[tokio::test]
    async fn table_alignment_is_not_an_arbitrary_style() {
        let text=clean(r#"<table><tr><th style="text-align: left;">A</th><td style="text-align:center">B</td><td style="text-align:right;background:url(http://invalid)">C</td></tr></table>"#.to_string()).await.unwrap();
        assert_eq!(text.matches("style=").count(), 2);
        assert!(
            text.contains("text-align:left")
                && text.contains("text-align:center")
                && !text.contains("url(")
        );
    }
    #[tokio::test]
    async fn fenced_language_class_is_a_single_bounded_token() {
        let code=clean(r#"<pre><code class="language-rs">let a</code></pre><code class="language-c++">c</code><code class="language-a extra">x</code><p class="language-js">a</p>"#.to_string()).await.unwrap();
        assert_eq!(
            code,
            r#"<pre><code class="language-rs">let a</code></pre><code class="language-c++">c</code><code>x</code><p>a</p>"#
        );
    }

    #[tokio::test]
    async fn tiptap_round_trip_keeps_nested_states_ids_and_text_formatting() {
        let html = concat!(
            r#"<ul data-type="taskList"><li data-type="taskItem" data-task-id="_A97Y-1k" data-checked="true">"#,
            r#"<label><input type="checkbox" checked><span></span></label><div><p>复核</p>"#,
            r#"<ul data-type="taskList"><li data-type="taskItem" data-checked="false"><p>记录</p></li></ul>"#,
            "</div></li></ul><p><u>one</u><s>old</s><mark>two</mark><sub>2</sub><sup>3</sup></p>",
            "<table><tbody><tr><td>表格</td></tr></tbody></table>"
        );
        let safe = clean(html.to_owned()).await.unwrap();
        for required in [
            r#"data-task-id="_A97Y-1k""#,
            r#"data-checked="true""#,
            r#"data-checked="false""#,
            "<p>复核</p>",
            "<p>记录</p>",
            "<u>one</u>",
            "<s>old</s>",
            "<mark>two</mark>",
            "<sub>2</sub>",
            "<sup>3</sup>",
            "<td>表格</td>",
        ] {
            assert!(safe.contains(required), "lost {required}");
        }
        assert_eq!(safe.matches("taskItem").count(), 2);
        assert_eq!(safe.matches("taskList").count(), 2);
        assert!(!safe.contains("<input"));
        assert_eq!(clean(safe.clone()).await.unwrap(), safe);
    }

    #[tokio::test]
    async fn non_editor_metadata_form_controls_and_invalid_ids_are_not_retained() {
        let safe = clean(concat!(
            r#"<ol data-type="taskList"><li data-type="other" data-checked="yes" data-task-id="a b">"#,
            r#"<input name="foreign"><p data-task-id="wrong">keep</p></li></ol>"#,
            r#"<ul data-type="taskItem"><li data-task-id="a/b">text</li></ul>"#
        ).to_string()).await.unwrap();
        assert_eq!(
            safe,
            r#"<ol data-type="taskList"><li><p>keep</p></li></ol><ul><li>text</li></ul>"#
        );
        assert!(clean("invalid\0text".into()).await.is_err());
    }
}
