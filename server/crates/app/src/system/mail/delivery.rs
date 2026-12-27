//! Post-commit account mail. Bounded queue, bounded SMTP operation, no raw
//! responses or addresses in logs. A lost final acknowledgement is ambiguous:
//! do not automatically replay an accepted security mail.
use super::Runtime;
use crate::{Config, system::settings};
use astering_identity::{AccountMail, Notice};
use email_address::EmailAddress;
use mail_send::{Credentials, SmtpClientBuilder, mail_builder::MessageBuilder};
use smtp_proto::{AUTH_CRAM_MD5, AUTH_LOGIN, AUTH_PLAIN};
use std::result::Result;
use std::{sync::Arc, time::Duration};
use tokio::{
    sync::{Mutex, mpsc, oneshot},
    task::JoinHandle,
};
use zeroize::Zeroizing;

type Job = (oneshot::Sender<()>, JoinHandle<()>);
#[derive(Default)]
pub(crate) struct Dispatch(Mutex<Option<Job>>);

impl Dispatch {
    pub(in crate::system) fn new(
        cfg: &mut Config,
        store: Arc<settings::Store>,
    ) -> Result<Self, &'static str> {
        match std::env::var("ASTERING_JOBS_MAIL").as_deref() {
            Err(std::env::VarError::NotPresent) | Ok("0" | "false") => return Ok(Self::default()),
            Ok("1" | "true") => {}
            _ => return Err("Expected ASTERING_JOBS_MAIL=0 or 1"),
        }
        let (start, mut rx) = mpsc::channel::<AccountMail>(64);
        let (stop, mut shutdown) = oneshot::channel::<()>();
        cfg.auth.enable_account_mail(start);
        let job = tokio::spawn(async move {
            let mut draining = false;
            loop {
                tokio::select! {
                _=&mut shutdown,if !draining=>{rx.close();draining=true;}
                data=rx.recv()=>{
                let Some(mail)=data else{break};
                let source=store.clone();
                let result=async{
                let config=tokio::task::spawn_blocking(move||source.read()).await.map_err(|_|"settings")?.map_err(|_|"settings")?;
                deliver(&config,mail).await
                };
                match tokio::time::timeout(Duration::from_secs(30),result).await{
                Ok(Ok(()))=>tracing::info!("SMTP accepted account mail"),
                Ok(Err(stage))=>tracing::warn!(stage,"Account mail was not confirmed"),
                Err(_)=>tracing::warn!("Account mail timed out"),
                }
                }
                }
            }
        });
        Ok(Self(Mutex::new(Some((stop, job)))))
    }
    pub(crate) async fn drain(&self) {
        if let Some((stop, mut job)) = self.0.lock().await.take() {
            let _ = stop.send(());
            if tokio::time::timeout(Duration::from_secs(35), &mut job)
                .await
                .is_err()
            {
                job.abort();
                tracing::warn!("SMTP shutdown deadline reached");
            }
        }
    }
}

fn letter(notice: Notice) -> (&'static str, Zeroizing<String>) {
    let (title,mut body)=match notice{
 Notice::ExportReady{link}=>("个人数据包已生成 · Your data export is ready",format!("你的个人数据包已生成。请在 7 天内登录 Astering 并验证身份后下载。\nYour archive is ready. Sign in to Astering and verify your identity to download it within 7 days.\n\n{link}")),
 Notice::Deletion{link}=>("确认注销账号 · Confirm account deletion",format!("只有在你决定注销账号时才打开此链接。\nOpen this link only if you requested account deletion.\n\n{}",link.as_str())),
 Notice::Confirmation{link,registration}=>(
 if registration{"激活账号 · Activate your account"}else{"确认邮箱变更 · Confirm your email"},
 format!("打开链接确认你的邮箱地址。\nFollow this link to verify your email address.\n\n{}",link.as_str())),
 Notice::Reset{link}=>("重设密码 · Reset your password",format!("打开此链接设置新密码，请不要转发。\nUse this private link to choose a new password. Do not forward it.\n\n{}",link.as_str())),
 Notice::PasswordChanged=>("密码已更新 · Password changed","账号密码已经变更。\nYour account password has changed.".into()),
 Notice::InvalidTotp=>("动态验证码错误 · Invalid verification code","登录时输入的动态验证码不正确。\nAn incorrect verification code was entered at sign-in.".into()),
 Notice::AccountLocked=>("账号暂时锁定 · Account locked","请通过重设密码恢复账号。\nReset your password to recover access.".into()),
 Notice::ChangeRequested{new_email}=>("邮箱变更申请 · Email change requested",format!("有人申请将账号邮箱改为 {new_email}。\nA request was made to change the account email to {new_email}.")),
 };
    body.push_str("\n\n如果这不是你的操作，请联系站点管理员。\nIf this was not you, contact your site administrator.\n\nAstering");
    (title, Zeroizing::new(body))
}
fn valid_address(address: &str) -> bool {
    !address
        .chars()
        .any(|c| c.is_control() || c.is_whitespace() || "<>".contains(c))
        && EmailAddress::is_valid(address)
}
async fn deliver(c: &Runtime, mail: AccountMail) -> Result<(), &'static str> {
    let (subject, body) = letter(mail.notice);
    send(c, &mail.recipient, subject, body.as_str()).await
}

// The business queue shares transport and TLS policy with account mail.
// Content is always plain text and the subject is developer-controlled.
pub(in crate::system) async fn send(
    c: &Runtime,
    recipient: &str,
    subject: &'static str,
    text: &str,
) -> Result<(), &'static str> {
    if !c.enabled {
        return Err("disabled");
    }
    if !valid_address(recipient)
        || !valid_address(&c.from_email)
        || c.host.is_empty()
        || c.host.chars().any(char::is_control)
    {
        return Err("address");
    }
    let message = MessageBuilder::new()
        .from(("Astering", c.from_email.as_str()))
        .to(recipient)
        .subject(format!("[Astering] {subject}"))
        .text_body(text);
    let implicit = c.tls_mode == "tls" || c.tls_mode == "auto" && c.port == 465;
    let mut builder = SmtpClientBuilder::new(c.host.as_str(), c.port)
        .map_err(|_| "configuration")?
        .implicit_tls(implicit)
        .say_ehlo(false)
        .helo_host("astering.local")
        .timeout(Duration::from_secs(12));
    if c.skip_tls_verify {
        builder = builder.allow_invalid_certs()
    }
    // Permit plaintext only for an explicitly local relay without credentials.
    if c.tls_mode == "auto" && c.auth_type == "none" && !implicit && c.host == "127.0.0.1" {
        let mut relay = builder.connect_plain().await.map_err(|_| "connect")?;
        relay.ehlo("astering.local").await.map_err(|_| "ehlo")?;
        relay.send(message).await.map_err(|_| "delivery")?;
        let _ = relay.quit().await;
        return Ok(());
    }
    let mut server = builder.connect().await.map_err(|_| "secure connection")?;
    let mut caps = server.ehlo("astering.local").await.map_err(|_| "ehlo")?;
    if c.auth_type != "none" {
        let selected = match c.auth_type.as_str() {
            "plain" => AUTH_PLAIN,
            "login" => AUTH_LOGIN,
            "cram-md5" => AUTH_CRAM_MD5,
            _ => return Err("authentication mode"),
        };
        caps.auth_mechanisms &= selected;
        if caps.auth_mechanisms == 0 || c.username.is_empty() || c.password.is_empty() {
            return Err("authentication settings");
        }
        let creds = Credentials::Plain {
            username: c.username.as_str(),
            secret: c.password.as_str(),
        };
        server
            .authenticate(&creds, &caps)
            .await
            .map_err(|_| "authentication")?;
    }
    server.send(message).await.map_err(|_| "delivery")?;
    let _ = server.quit().await;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn fixed_headers_and_private_content() {
        let (title, body) = letter(Notice::Reset {
            link: Zeroizing::new("https://example.test/secret".into()),
        });
        assert!(!title.contains("secret"));
        assert!(body.contains("https://example.test/secret"));
        assert!(!valid_address(
            "someone@example.test\r\nBcc: other@example.test"
        ));
        assert!(valid_address("owner@example.test"));
    }
}
