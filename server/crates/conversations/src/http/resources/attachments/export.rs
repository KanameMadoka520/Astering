//! Render from the allow-listed public conversation only. Archive members are
//! derived from verified hashes and file names, never from a supplied path.
use super::{
    Actor, Api, Blobs, ChatAttachment, ChatPath, Error, Files, Result, id_of, media, response,
};
use crate::{detail::wire::Conversation, record::Record};
use axum::{
    Extension,
    extract::{Query, State, rejection::QueryRejection},
    response::Response,
};
use chrono::{DateTime, FixedOffset};
use serde::Deserialize;
use std::{
    collections::BTreeMap,
    fmt::Write as _,
    io::{Cursor, Write as _},
};
use zip::{CompressionMethod, ZipWriter, write::SimpleFileOptions};

#[derive(Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum Format {
    Json,
    Md,
    #[default]
    Zip,
}

#[derive(Default, Deserialize)]
#[serde(default)]
pub(super) struct Export {
    format: Format,
}

impl Format {
    fn extension_and_mime(&self) -> (&'static str, &'static str) {
        match self {
            Format::Json => ("json", "application/json"),
            Format::Md => ("md", "text/markdown; charset=utf-8"),
            Format::Zip => ("zip", "application/zip"),
        }
    }
}

fn label(s: &str) -> String {
    s.replace('\\', "\\\\")
        .replace('[', "\\[")
        .replace(']', "\\]")
        .replace(['\r', '\n'], " ")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

fn time(input: &str, separator: bool) -> String {
    if input.starts_with("0001-01-01T00:00:00Z") {
        return String::new();
    }
    let Ok(value) = DateTime::parse_from_rfc3339(input) else {
        return String::new();
    };
    let zone = FixedOffset::east_opt(8 * 3600).expect("GMT+8");
    format!(
        "{}{} GMT+8",
        if separator { " · " } else { "" },
        value.with_timezone(&zone).format("%Y-%m-%d %H:%M:%S")
    )
}

type Paths<'a> = BTreeMap<&'a str, String>;

fn links(out: &mut String, items: &[ChatAttachment], available: &Paths<'_>) {
    for file in items {
        let text = label(&file.name);
        let Some(path) = available.get(file.id.as_str()) else {
            let _ = writeln!(out, "\n> [Attachment missing / 附件已丢失] {text}\n");
            continue;
        };
        let bang = if media::is_image(&file.mime) { "!" } else { "" };
        let href = path
            .replace('%', "%25")
            .replace('<', "%3C")
            .replace('>', "%3E")
            .replace('#', "%23")
            .replace('?', "%3F");
        let _ = writeln!(out, "\n{bang}[{text}](<{href}>)\n");
    }
}

fn markdown(c: &Conversation, available: &Paths<'_>) -> Result<String> {
    let mut out = format!(
        "# {}\n\nConversation / 会话 ID: `{}`\n\nCreated / 创建时间: {}\n\n",
        label(&c.title),
        c.id,
        time(&c.created, false)
    );
    for turn in &c.turns {
        let _ = writeln!(
            out,
            "## You / 你{}\n\n{}\n",
            time(&turn.started, true),
            turn.prompt
        );
        links(&mut out, &turn.attachments, available);
        for entry in &turn.steering {
            let _ = writeln!(
                out,
                "### Additional instruction / 补充指令{} · {}\n\n{}\n",
                time(&entry.created, true),
                entry.status,
                entry.message
            );
        }
        let result = &turn.result;
        let _ = writeln!(
            out,
            "## Arona / 阿罗娜{}\n\n{}\n",
            time(turn.finished.as_deref().unwrap_or_default(), true),
            result.reply
        );
        if !result.error.is_empty() {
            let _ = writeln!(out, "> {}\n", result.error);
        }
        let _ = writeln!(
            out,
            "Status / 状态: {} · Model / 模型: {} · Duration / 耗时: {:.2} s\n",
            turn.status,
            label(&result.model),
            result.duration_ms as f64 / 1000.
        );
        if result.usage.reported {
            let _ = writeln!(
                out,
                "Tokens: {} input / {} output\n",
                result.usage.input, result.usage.output
            );
        }
        if !result.actions.is_empty() {
            let _ = writeln!(
                out,
                "### Tool results / 工具执行记录\n\n````json\n{}\n````\n",
                serde_json::to_string_pretty(&result.actions)?
            );
        }
    }
    if !c.draft_attachments.is_empty() {
        out.push_str("## Unsent attachments / 未发送附件\n\n");
        links(&mut out, &c.draft_attachments, available);
    }
    for summary in &c.compactions {
        let _ = writeln!(
            out,
            "## Context summary / 上下文摘要\n\n{}\n",
            summary.summary
        );
    }
    Ok(out)
}

fn member(file: &ChatAttachment) -> Result<String> {
    if file.id.len() != 64
        || !file
            .id
            .bytes()
            .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
    {
        return Err(Error::InvalidRecord);
    }
    let name = media::clean(&file.name)
        .unwrap_or_else(|| "attachment".into())
        .replace("..", "_")
        .replace(':', "_");
    Ok(format!("attachments/{}/{name}", file.id))
}

fn render(
    c: &Conversation,
    format: &Format,
    blobs: Blobs<'_>,
    cancel: &crate::Cancellation,
) -> Result<Vec<u8>> {
    if *format == Format::Json {
        return Ok(serde_json::to_vec_pretty(c)?);
    }
    let mut paths = Paths::default();
    let mut files: BTreeMap<&str, Vec<&ChatAttachment>> = BTreeMap::new();
    for file in c.attachments().filter(|a| !a.missing) {
        files.entry(&file.id).or_default().push(file);
    }
    let mut archive = ZipWriter::new(Cursor::new(Vec::new()));
    let mut total = 0usize;
    let text = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
    let uncompressed = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
    let io = |_| Error::Storage;
    for (hash, items) in files {
        cancel.check()?;
        let path = member(items[0])?;
        if *format == Format::Zip {
            let bytes = match blobs.choose(items.into_iter(), hash) {
                Ok((_, data)) => data,
                Err(Error::Missing) => continue,
                Err(e) => return Err(e),
            };
            total += bytes.len();
            if total > 256 * 1024 * 1024 {
                return Err(Error::InvalidAttachment);
            }
            archive.start_file(&path, uncompressed).map_err(io)?;
            archive.write_all(&bytes)?;
        }
        paths.insert(hash, path);
    }
    let body = markdown(c, &paths)?;
    if *format == Format::Md {
        return Ok(body.into_bytes());
    }
    archive.start_file("conversation.md", text).map_err(io)?;
    archive.write_all(body.as_bytes())?;
    archive.start_file("conversation.json", text).map_err(io)?;
    serde_json::to_writer(&mut archive, c)?;
    archive.write_all(b"\n")?;
    Ok(archive.finish().map_err(io)?.into_inner())
}

pub(super) async fn download(
    State(api): State<Api>,
    Extension((user, principal)): Actor,
    path: ChatPath,
    query: std::result::Result<Query<Export>, QueryRejection>,
) -> Response {
    let (Some(id), Ok(Query(Export { format }))) = (id_of(path), query) else {
        return api.invalid();
    };
    let access = api.access(principal);
    api.directory
        .job(&api.directory.0.readers, move |inner, cancel| {
            let files: Files<'_> = inner.files(user)?;
            let (stamp, raw) = files.load_record(id)?;
            let mut detail = Conversation::from_record(&Record::from_bytes(&raw, id)?, &raw)?;
            drop(raw);
            let ids = detail.drive_ids();
            let sizes = access.drive(ids.clone())?;
            detail.decorate(&files, stamp.size(), &sizes)?;
            let (extension, mime) = format.extension_and_mime();
            let blobs = Blobs {
                base: &inner.base,
                files: &files,
                access: &access,
                authorized: Some(&sizes),
            };
            let bytes = render(&detail, &format, blobs, cancel)?;
            if files.stamp(id)? != stamp || access.drive(ids)? != sizes {
                return Err(Error::Changed);
            }
            cancel.check()?;
            response(&format!("conversation-{id}.{extension}"), mime, bytes, None)
        })
        .await
        .unwrap_or_else(|e| api.error(e))
}
