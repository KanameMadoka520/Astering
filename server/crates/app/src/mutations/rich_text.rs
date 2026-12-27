//! .81 uses TipTap taskItems. The <li> carries the state. Never trust a
//! submitted form control to render or change an item on another user's page.
use std::borrow::Cow;

pub(crate) fn checklists() -> ammonia::Builder<'static> {
    let mut rules = ammonia::Builder::default();
    rules
        .add_tag_attributes("ul", ["data-type"])
        .add_tag_attributes("ol", ["data-type"])
        .add_tag_attributes("li", ["data-type", "data-checked", "data-task-id"])
        .attribute_filter(|tag, name, value| {
            let valid = match (tag, name) {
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
