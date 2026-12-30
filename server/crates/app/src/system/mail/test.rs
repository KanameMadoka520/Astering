use super::{Message, allowed, delivery};
use crate::{Actor, Application, Problem, Result, object::NamedJson};
use axum::{
    extract::{State, rejection::JsonRejection},
    http::{HeaderMap, StatusCode},
};
use serde::Deserialize;
use std::time::Duration;
use tokio::time::Instant;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(in crate::system) struct TestMail {
    recipient: String,
    revision: i64,
}

pub(in crate::system) async fn send(
    State(app): State<Application>,
    actor: Actor,
    headers: HeaderMap,
    input: std::result::Result<NamedJson<TestMail>, JsonRejection>,
) -> Result<StatusCode> {
    if !allowed(actor.id()) {
        return Err(Message::Forbidden.error(&headers));
    }
    let TestMail {
        recipient,
        revision,
    } = input.map_err(|_| Problem::invalid())?.0;
    let recipient = recipient.trim();
    if !delivery::valid_address(recipient) || revision < 0 {
        return Err(Problem::invalid());
    }
    let tx = app.0.auth.begin_authorized(&actor.0).await?;
    let system = &app.0.system;
    let runtime = system
        .smtp()
        .await
        .map_err(|_| Message::Unavailable.error(&headers))?;
    if runtime.revision != revision {
        return Err(Message::Conflict.error(&headers));
    }
    if !runtime.enabled {
        return Err(error(&headers, "disabled"));
    }
    tx.commit().await?;

    // Keep an explicit test separate from the account queue. Limit it to one
    // delivery at a time even when several admins share the same relay.
    let mut last = system
        .mail_test
        .try_lock()
        .map_err(|_| error(&headers, "busy"))?;
    if last.is_some_and(|time| time.elapsed() < Duration::from_secs(15)) {
        return Err(error(&headers, "busy"));
    }
    *last = Some(Instant::now());
    delivery::test(&runtime, recipient, &app.0.public_url)
        .await
        .map_err(|stage| error(&headers, stage))?;
    Ok(StatusCode::NO_CONTENT)
}

fn error(headers: &HeaderMap, stage: &str) -> Problem {
    let (status, en, cn) = match stage {
        "disabled" => (
            StatusCode::UNPROCESSABLE_ENTITY,
            "Enable and save SMTP before testing.",
            "请启用 SMTP 发信并保存后再测试。",
        ),
        "busy" => (
            StatusCode::TOO_MANY_REQUESTS,
            "Wait 15 seconds before sending another test email.",
            "请等待 15 秒再发送下一封测试邮件。",
        ),
        "tls" => (
            StatusCode::BAD_GATEWAY,
            "The SMTP TLS handshake failed. Check the server CA bundle and relay certificate.",
            "SMTP TLS 握手失败。请检查服务器 CA 证书库和中继证书。",
        ),
        "configuration" | "address" => (
            StatusCode::BAD_GATEWAY,
            "Check the SMTP host, sender address and server CA bundle.",
            "请检查 SMTP 主机、发信邮箱和服务器 CA 证书库。",
        ),
        "authentication" | "authentication settings" | "authentication mode" => (
            StatusCode::BAD_GATEWAY,
            "SMTP authentication failed. Check the method, username and password.",
            "SMTP 认证失败。请检查认证方式、用户名和密码。",
        ),
        "delivery" => (
            StatusCode::BAD_GATEWAY,
            "The relay did not confirm delivery. Check its logs and the inbox before retrying.",
            "中继没有确认接收邮件。请先检查中继记录和收件箱，再决定是否重试。",
        ),
        "timeout" => (
            StatusCode::GATEWAY_TIMEOUT,
            "The test timed out. Check the relay logs and inbox before retrying.",
            "测试超时。请先检查中继记录和收件箱，再决定是否重试。",
        ),
        _ => (
            StatusCode::BAD_GATEWAY,
            "The SMTP connection failed. Check the host, port and encryption mode.",
            "SMTP 连接失败。请检查主机、端口和加密方式。",
        ),
    };
    Problem::Request(status, 0, if super::chinese(headers) { cn } else { en })
}
