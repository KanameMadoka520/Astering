//! Recognize a portable editor image before the sanitizer removes DOM ids.
//! Never look up a source id in the destination or contact the old server.
use crate::{Problem, Result, drive::richtext::image_source, imports::sources::Task};
use lol_html::{Settings, element, rewrite_str};
use std::collections::BTreeSet;

pub(crate) fn prepare_images(task: &mut Task) -> Result<()> {
    if task.attachments.is_empty() {
        return Ok(());
    }
    let files = task.attachments.iter().filter_map(|file| file.id).collect();
    normalize(&mut task.description, task.id, &files)?;
    for comment in &mut task.comments {
        normalize(&mut comment.text, task.id, &files)?;
    }
    Ok(())
}

fn normalize(body: &mut String, task: i64, files: &BTreeSet<i64>) -> Result<()> {
    if !body.contains("tiptap-image-") {
        return Ok(());
    }
    if body.len() > 1_000_000 || body.contains('\0') {
        return Err(Problem::invalid());
    }
    let prefix = format!("tiptap-image-{task}-");
    *body = rewrite_str(
        body,
        Settings {
            element_content_handlers: vec![element!("img", |img| {
                if img.get_attribute("src").as_deref() != Some("#") {
                    return Ok(());
                }
                let Some(marker) = img.get_attribute("id") else {
                    return Ok(());
                };
                let Some(id) = marker
                    .strip_prefix(&prefix)
                    .and_then(|s| s.parse::<i64>().ok())
                else {
                    return Ok(());
                };
                if id < 1 || !files.contains(&id) || marker != format!("{prefix}{id}") {
                    return Ok(());
                }
                let Some(source) = img.get_attribute("data-src") else {
                    return Ok(());
                };
                let Some((path, Some(url))) = image_source(&source, "https") else {
                    return Ok(());
                };
                let suffix = format!("/tasks/{task}/attachments/{id}");
                if url.query().is_none()
                    && url.fragment().is_none()
                    && path == url.path()
                    && path.ends_with(&suffix)
                {
                    // The normal sanitizer still runs. Links::rewrite will
                    // resolve both ids through this particular task's import.
                    img.set_attribute("data-src", &format!("/api/v2{suffix}"))?;
                }
                Ok(())
            })],
            ..Settings::default()
        },
    )
    .map_err(|_| Problem::invalid())?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn image(marker: &str, path: &str) -> String {
        format!(r##"<img src="#" data-src="{path}" id="tiptap-image-{marker}" alt="Photo">"##)
    }

    #[test]
    fn matches_only_the_uploaded_image_in_its_own_task() {
        let files = [5].into();
        let old = "https://previous.invalid/folder/api/v1/tasks/9/attachments/5";
        let mut html = image("9-5", old);
        normalize(&mut html, 9, &files).unwrap();
        assert_eq!(html, image("9-5", "/api/v2/tasks/9/attachments/5"));
        for original in [
            image("9-6", "https://old.invalid/api/v2/tasks/9/attachments/6"),
            image("9-5", "https://old.invalid/api/v2/tasks/10/attachments/5"),
            image("9-5", "https://old.invalid/api/v2/tasks/9/attachments/55"),
            image("9-5", "https://old.invalid/a/../tasks/9/attachments/5"),
            image("9-5", "https://old.invalid/tasks/9/attachments/5?other=1"),
            image("9-5", "https://user@old.invalid/tasks/9/attachments/5"),
            image("9-5", "https://old.invalid/view#/tasks/9/attachments/5"),
            image("9-05", old),
            image("10-5", old),
            image("9-5", old).replace(r##"src="#""##, r#"src="image.png""#),
            format!(r#"<img src="{old}" alt="tiptap-image-9-5">"#),
        ] {
            let mut html = original.clone();
            normalize(&mut html, 9, &files).unwrap();
            assert_eq!(html, original);
        }
    }
}
