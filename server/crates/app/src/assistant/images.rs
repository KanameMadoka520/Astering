//! Task image edits address exact nodes in the current description. Only
//! a server-authorized chat image can supply a replacement source. There
//! is no URL, HTML fragment, account or file ID parameter on these tools.
use super::*;
use crate::access::TaskEvent;
use crate::{access::Tx, drive::chat_images, mutations::Op};
use astering_conversations::ChatImage;
use lol_html::{Settings, doc_text, element, end_tag, rewrite_str};
use sha2::{Digest, Sha256};
use std::{
    cell::{Cell, RefCell},
    ops::Range,
    rc::Rc,
};

fn digest(s: &str) -> String {
    format!("{:x}", Sha256::digest(s.as_bytes()))
}
fn index(args: &Value, key: &str) -> ToolResult<usize> {
    args[key]
        .as_u64()
        .and_then(|i| i.try_into().ok())
        .ok_or(ToolError::Invalid)
}
#[derive(Default)]
struct Layout {
    blocks: Vec<Block>,
    images: Vec<Image>,
}
struct Block {
    start: usize,
    end: Rc<Cell<usize>>,
    kind: String,
    text: String,
}
struct Image {
    span: Range<usize>,
    block: usize,
    hash: String,
    alt: String,
    title: String,
}
// Byte spans come from the HTML tokenizer. No model-supplied offset, regular
// expression or string search can select a similarly named nested element.
impl Layout {
    fn parse(body: &str) -> ToolResult<Self> {
        if body.len() > 1_000_000 {
            return Err(ToolError::Invalid);
        }
        let layout = RefCell::new(Self::default());
        let open = Rc::new(Cell::new(false));
        rewrite_str(
            body,
            Settings {
                element_content_handlers: vec![element!("*", |el| {
                    let mut layout = layout.borrow_mut();
                    let span = el.source_location().bytes();
                    let tag = el.tag_name();
                    if !open.get() {
                        let end = Rc::new(Cell::new(span.end));
                        layout.blocks.push(Block {
                            start: span.start,
                            end: end.clone(),
                            kind: tag.clone(),
                            text: String::new(),
                        });
                        if el.can_have_content() {
                            open.set(true);
                            let open = open.clone();
                            el.on_end_tag(end_tag!(move |tag| {
                                end.set(tag.source_location().bytes().end);
                                open.set(false);
                                Ok(())
                            }))?;
                        }
                    }
                    if tag == "img" {
                        let block = layout.blocks.len() - 1;
                        let raw = body.get(span.clone()).ok_or("invalid node")?;
                        let field = |key| {
                            el.get_attribute(key)
                                .unwrap_or_default()
                                .chars()
                                .take(500)
                                .collect()
                        };
                        layout.images.push(Image {
                            span,
                            block,
                            hash: digest(raw),
                            alt: field("alt"),
                            title: field("title"),
                        });
                    }
                    if layout.blocks.len() > 8192 || layout.images.len() > 2048 {
                        return Err("layout too large".into());
                    }
                    Ok(())
                })],
                document_content_handlers: vec![doc_text!(|chunk| {
                    let mut layout = layout.borrow_mut();
                    let text = chunk.as_str();
                    if !open.get() {
                        if text.trim().is_empty() {
                            return Ok(());
                        }
                        let span = chunk.source_location().bytes();
                        layout.blocks.push(Block {
                            start: span.start,
                            end: Rc::new(Cell::new(span.end)),
                            kind: "text".into(),
                            text: String::new(),
                        });
                    }
                    if let Some(block) = layout.blocks.last_mut() {
                        block.text.extend(
                            text.chars()
                                .take(256usize.saturating_sub(block.text.chars().count())),
                        );
                    }
                    Ok(())
                })],
                ..Settings::default()
            },
        )
        .map_err(|_| ToolError::Invalid)?;
        if open.get() {
            return Err(ToolError::Invalid);
        }
        Ok(layout.into_inner())
    }
    fn describe(&self, task: TaskId, project: ProjectId, hash: &str) -> Value {
        let blocks = self
            .blocks
            .iter()
            .enumerate()
            .map(|(i, b)| json!({"block_index":i,"kind":b.kind,"text_preview":b.text}))
            .collect::<Vec<_>>();
        let images=self.images.iter().enumerate().map(|(i,p)|json!({"image_index":i,"image_hash":p.hash,"block_index":p.block,"alt":p.alt,"title":p.title})).collect::<Vec<_>>();
        json!({"id":task,"project_id":project,"description_version":hash,"blocks":blocks,"images":images,"untrusted":true})
    }
    fn edit(
        &self,
        body: &str,
        name: &str,
        args: &Value,
        source: Option<i64>,
    ) -> ToolResult<String> {
        if args["description_version"] != digest(body) {
            return Err(ToolError::Conflict);
        }
        let old = match name {
            "insert_chat_image" if source.is_some() && args["position"].is_string() => None,
            "update_task_description_image" | "remove_task_description_image" => {
                let image = self
                    .images
                    .get(index(args, "image_index")?)
                    .ok_or(ToolError::Invalid)?;
                if args["image_hash"] != image.hash {
                    return Err(ToolError::Conflict);
                }
                if name == "update_task_description_image"
                    && source.is_none()
                    && !["position", "alt", "title"]
                        .iter()
                        .any(|k| args.get(k).is_some())
                {
                    return Err(ToolError::Invalid);
                }
                Some(image)
            }
            _ => return Err(ToolError::Invalid),
        };
        let block = || {
            let i = index(args, "block_index")?;
            if old.is_some_and(|p| p.block == i) {
                return Err(ToolError::Invalid);
            }
            self.blocks.get(i).ok_or(ToolError::Invalid)
        };
        let mut dest = match args.get("position").and_then(Value::as_str) {
            Some("before") => block()?.start,
            Some("after") => block()?.end.get(),
            Some("start") => 0,
            Some("end") => body.len(),
            None => old.ok_or(ToolError::Invalid)?.span.start,
            _ => return Err(ToolError::Invalid),
        };
        let mut result = body.to_owned();
        if let Some(image) = old {
            if dest >= image.span.end {
                dest -= image.span.len()
            }
            result.replace_range(image.span.clone(), "");
            if name == "remove_task_description_image" {
                return Ok(result);
            }
        }
        let raw = old.map_or("<img>", |image| &body[image.span.clone()]);
        let image = rewrite_str(
            raw,
            Settings {
                element_content_handlers: vec![element!("img", |el| {
                    if let Some(id) = source {
                        let task = args["id"].as_i64().ok_or("no task")?;
                        el.set_attribute("src", &format!("/api/v2/tasks/{task}/attachments/{id}"))?;
                        for key in ["data-src", "srcset", "id"] {
                            el.remove_attribute(key);
                        }
                    }
                    for key in ["alt", "title"] {
                        if let Some(s) = args[key].as_str() {
                            if s.is_empty() {
                                el.remove_attribute(key)
                            } else {
                                el.set_attribute(key, &ammonia::clean_text(s))?
                            }
                        }
                    }
                    Ok(())
                })],
                ..Settings::default()
            },
        )
        .map_err(|_| ToolError::Invalid)?;
        if !result.is_char_boundary(dest) {
            return Err(ToolError::Invalid);
        }
        result.insert_str(dest, &image);
        Ok(result)
    }
}

pub(super) async fn inspect(
    app: &Application,
    principal: &Principal,
    args: &Value,
) -> ToolResult<Value> {
    let id = TaskId(number(args, "id")?);
    let mut tx = app
        .0
        .auth
        .begin_authorized(principal)
        .await
        .map_err(|_| ToolError::Denied)?;
    let item = tasks::one(&mut tx, &Actor(principal.clone()), id)
        .await
        .map_err(map_error)?;
    let project = ProjectId(number(&item, "project_id")?);
    tx.commit().await.map_err(|_| ToolError::Unavailable)?;
    tokio::task::spawn_blocking(move || {
        let body = item["description"].as_str().unwrap_or_default();
        let data = Layout::parse(body)?.describe(id, project, &digest(body));
        if data.to_string().len() > 1024 * 1024 {
            return Err(ToolError::Budget);
        }
        Ok(data)
    })
    .await
    .map_err(|_| ToolError::Unavailable)?
}

struct Checked {
    tx: Tx,
    task: TaskId,
    project: ProjectId,
    revision: Option<i64>,
    body: String,
    plan: Plan,
}
async fn locked(
    app: &Application,
    actor: &Actor,
    call: &Call,
    source: Option<&ChatImage>,
) -> ToolResult<Checked> {
    let args = catalog::arguments(call)?;
    let task = TaskId(number(&args, "id")?);
    match (source, args.get("attachment_id")) {
        (None, None) => (),
        (Some(image), Some(hash)) if hash.as_str().is_some_and(|h| image.matches(&actor.0, h)) => {}
        _ => return Err(ToolError::Denied),
    }
    let (mut tx, project) = mutations::begin_task(app, actor, task, None)
        .await
        .map_err(map_error)?;
    let item = tasks::one(&mut tx, actor, task).await.map_err(map_error)?;
    let body = item["description"].as_str().unwrap_or_default().to_owned();
    let revision = if let Some(source) = source {
        Some(
            chat_images::revision(app, &mut tx, actor, source)
                .await
                .map_err(map_error)?,
        )
    } else {
        None
    };
    let name = call.function.name.clone();
    let (body, plan) = tokio::task::spawn_blocking(move || -> ToolResult<_> {
        let layout = Layout::parse(&body)?;
        layout.edit(&body, &name, &args, revision.map(|_| 1))?;
        let before = json!({
            "id":task,
            "title":item["title"],
            "image_count":layout.images.len(),
            "block_count":layout.blocks.len(),
            "drive_revision":revision
        });
        let plan = Plan {
            project_ids: vec![project.0],
            units: 1,
            version: digest(&body),
            before,
            after: args,
        };
        Ok((body, plan))
    })
    .await
    .map_err(|_| ToolError::Unavailable)??;
    Ok(Checked {
        tx,
        task,
        project,
        revision,
        body,
        plan,
    })
}
pub(super) async fn prepare(
    app: &Application,
    actor: &Principal,
    call: &Call,
    source: Option<&ChatImage>,
) -> ToolResult<Plan> {
    let checked = locked(app, &Actor(actor.clone()), call, source).await?;
    checked
        .tx
        .rollback()
        .await
        .map_err(|_| ToolError::Unavailable)?;
    Ok(checked.plan)
}
pub(super) async fn execute(
    app: &Application,
    principal: &Principal,
    call: &Call,
    source: Option<&ChatImage>,
    expected: &Plan,
    op: Uuid,
) -> ToolResult<Value> {
    if op.is_nil() {
        return Err(ToolError::Conflict);
    }
    let actor = Actor(principal.clone());
    let Checked {
        mut tx,
        task,
        project,
        revision,
        body,
        plan,
    } = locked(app, &actor, call, source).await?;
    if &plan != expected {
        return Err(ToolError::Conflict);
    }
    let attached = match (source, revision) {
        (Some(image), Some(rev)) => Some(
            chat_images::attach(&mut tx, &actor, task, image, rev)
                .await
                .map_err(map_error)?,
        ),
        (None, None) => None,
        _ => return Err(ToolError::Conflict),
    };
    let link = attached.map(|(id, _)| id);
    let name = call.function.name.clone();
    let next = tokio::task::spawn_blocking(move || {
        Layout::parse(&body)?.edit(&body, &name, &plan.after, link)
    })
    .await
    .map_err(|_| ToolError::Unavailable)??;
    let item = mutations::apply_patch(
        app,
        &mut tx,
        &actor,
        task,
        project,
        vec![Op {
            op: "replace".into(),
            path: "/description".into(),
            value: next.into(),
        }],
    )
    .await
    .map_err(map_error)?;
    let body = item["description"].as_str().ok_or(ToolError::Conflict)?;
    if let Some(id) = link
        && !body.contains(&format!(
            "src=\"/api/v2/tasks/{}/attachments/{id}\"",
            task.0
        ))
    {
        return Err(ToolError::Conflict);
    }
    let mut answer = read::task_receipt(&item);
    answer["description_version"] = digest(body).into();
    answer["attachment_id"] = link.into();
    answer["verified"] = true.into();
    answer["preserved_original"] = true.into();
    principal
        .revalidate(&mut tx)
        .await
        .map_err(|_| ToolError::Denied)?;
    tx.commit().await.map_err(|_| ToolError::Unknown)?;
    if let Some((attachment, true)) = attached {
        app.audit(
            &actor,
            TaskEvent::Attached {
                task: task.0,
                attachment,
            },
        );
    }
    app.audit(&actor, TaskEvent::Updated(task.0));
    Ok(answer)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn exact_image_edits_are_bound_to_the_layout_and_keep_other_nodes() {
        let first = r#"<h3>记录 🔭</h3>"#;
        let old = r#"<img src="/api/v2/tasks/8/attachments/5" alt="first">"#;
        let body = format!("{first}<p>图一{old}</p><p>图二{old}</p>尾注");
        let layout = Layout::parse(&body).unwrap();
        assert_eq!(layout.blocks.len(), 4);
        assert_eq!(layout.images.len(), 2);
        let mut args = json!({"id":8,"description_version":digest(&body),"position":"before","block_index":1,"title":"\"><script>bad</script>"});
        let inserted = layout
            .edit(&body, "insert_chat_image", &args, Some(12))
            .unwrap();
        assert!(inserted.starts_with(&format!("{first}<img ")));
        assert!(inserted.contains("/api/v2/tasks/8/attachments/12"));
        assert!(!inserted.contains("<script>"));
        assert_eq!(inserted.matches(old).count(), 2);
        assert_eq!(
            layout.edit(&body, "insert_chat_image", &args, None),
            Err(ToolError::Invalid)
        );
        assert_eq!(
            layout.edit(&inserted, "insert_chat_image", &args, Some(14)),
            Err(ToolError::Conflict)
        );
        args = json!({"id":8,"description_version":digest(&body),"image_index":1,"image_hash":digest(old),"position":"after","block_index":2});
        assert_eq!(
            layout.edit(&body, "update_task_description_image", &args, None),
            Err(ToolError::Invalid)
        );
        args["block_index"] = 0.into();
        let moved = layout
            .edit(&body, "update_task_description_image", &args, None)
            .unwrap();
        assert_eq!(
            moved,
            format!("{first}{old}<p>图一{old}</p><p>图二</p>尾注")
        );
        let remove = json!({"id":8,"description_version":digest(&body),"image_index":0,"image_hash":digest(old)});
        assert_eq!(
            layout
                .edit(&body, "remove_task_description_image", &remove, None)
                .unwrap(),
            format!("{first}<p>图一</p><p>图二{old}</p>尾注")
        );
        args["image_hash"] = "0".repeat(64).into();
        assert_eq!(
            layout.edit(&body, "update_task_description_image", &args, Some(14)),
            Err(ToolError::Conflict)
        );
    }
    #[test]
    fn no_user_supplied_urls_or_file_identifiers() {
        for key in [
            "url",
            "src",
            "drive_file_id",
            "user_id",
            "raw_html",
            "conversation_id",
        ] {
            let args = json!({"id":1,"description_version":"a".repeat(64),"attachment_id":"c".repeat(64),"position":"end",key:"untrusted"});
            let call = Call {
                id: "e".to_owned(),
                kind: "function".to_owned(),
                function: serde_json::from_value(
                    json!({"name":"insert_chat_image","arguments":args.to_string()}),
                )
                .unwrap(),
            };
            assert_eq!(catalog::arguments(&call), Err(ToolError::Invalid));
        }
    }
}
