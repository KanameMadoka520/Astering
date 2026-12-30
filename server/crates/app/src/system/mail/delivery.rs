//! Post-commit account mail. Bounded queue, bounded SMTP operation, no raw
//! responses or addresses in logs. A lost final acknowledgement is ambiguous:
//! do not automatically replay an accepted security mail.
use super::Runtime;
use crate::{Config, system::settings};
use astering_identity::{AccountMail, Notice};
use email_address::EmailAddress;
use std::result::Result;
use std::{sync::Arc, time::Duration};
use tokio::{
    sync::{Mutex, mpsc, oneshot},
    task::JoinHandle,
};
use zeroize::Zeroizing;

mod queue;
mod session;

pub(super) fn validate() -> Result<(), &'static str> {
    queue::Limits::load().map(drop)
}

struct Job {
    stop: oneshot::Sender<()>,
    task: JoinHandle<()>,
    timeout: Duration,
}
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
        let limits = queue::Limits::load()?;
        let (start, rx) = mpsc::channel(limits.capacity);
        let (stop, shutdown) = oneshot::channel();
        cfg.auth.enable_account_mail(start);
        let task = tokio::spawn(queue::serve(store, rx, shutdown, limits.idle));
        let timeout = limits.idle + Duration::from_secs(10);
        Ok(Self(Mutex::new(Some(Job {
            stop,
            task,
            timeout,
        }))))
    }
    pub(crate) async fn drain(&self) {
        if let Some(Job {
            stop,
            mut task,
            timeout,
        }) = self.0.lock().await.take()
        {
            let _ = stop.send(());
            if tokio::time::timeout(timeout, &mut task).await.is_err() {
                task.abort();
                tracing::warn!("SMTP shutdown deadline reached");
            }
        }
    }
}

fn letter(notice: Notice) -> (&'static str, Zeroizing<String>) {
    let (title,mut body)=match notice{
 Notice::ExportReady{link}=>("个人数据包已生成 · Your data export is ready",format!("你的个人数据包已生成。请在 7 天内登录 Astering 并验证身份后下载。\nYour archive is ready. Sign in to Astering and verify your identity to download it within 7 days.\n\n{link}")),
 Notice::Deletion{link}=>("确认注销账号 · Confirm account deletion",format!(
     "只有在你决定注销账号时才打开此链接。链接在 24 小时内有效。登录并确认后，账号将在 72 小时后进入注销清理。要保留账号，请在到期前登录并取消注销。清理后将无法恢复个人数据。\n\n\
      Open this link only if you requested account deletion. The link expires in 24 hours. Once you sign in and confirm, your account is scheduled for deletion in 72 hours. To keep it, sign in and cancel deletion before the deadline. Deleted personal data cannot be recovered.\n\n{}",
     link.as_str())),
 Notice::Confirmation{link,registration}=>(
 if registration{"激活账号 · Activate your account"}else{"确认邮箱变更 · Confirm your email"},
 format!("打开链接确认你的邮箱地址。\nFollow this link to verify your email address.\n\n{}",link.as_str())),
 Notice::Reset{link}=>("重设密码 · Reset your password",format!("打开此链接设置新密码，请不要转发。\nUse this private link to choose a new password. Do not forward it.\n\n{}",link.as_str())),
 Notice::PasswordChanged=>("密码已更新 · Password changed","账号密码已经变更。\nYour account password has changed.".into()),
 Notice::InvalidPassword=>("连续登录失败 · Failed sign-in attempts","有人连续三次输入错误密码。请登录 Astering 查看登录设备，必要时更改密码并开启两步验证。\nThree consecutive sign-in attempts used an incorrect password. Check your devices in Astering, and consider changing your password and enabling two-factor authentication.".into()),
 Notice::InvalidTotp=>("动态验证码错误 · Invalid verification code","登录时输入的动态验证码不正确。\nAn incorrect verification code was entered at sign-in.".into()),
 Notice::AccountLocked=>("账号暂时锁定 · Account locked","请通过重设密码恢复账号。\nReset your password to recover access.".into()),
 Notice::ChangeRequested{new_email}=>("邮箱变更申请 · Email change requested",format!("有人申请将账号邮箱改为 {new_email}。\nA request was made to change the account email to {new_email}.")),
 };
    body.push_str("\n\n如果这不是你的操作，请联系站点管理员。\nIf this was not you, contact your site administrator.\n\nAstering");
    (title, Zeroizing::new(body))
}
pub(in crate::system) fn valid_address(address: &str) -> bool {
    address.len() <= 320
        && !address
            .chars()
            .any(|c| c.is_control() || c.is_whitespace() || "<>".contains(c))
        && EmailAddress::is_valid(address)
}
// The business queue shares transport and TLS policy with account mail.
// Content is always plain text and the subject is developer-controlled.
pub(in crate::system) async fn send(
    c: &Runtime,
    recipient: &str,
    subject: &'static str,
    text: &str,
) -> Result<(), &'static str> {
    session::deliver(c.clone(), None, recipient, subject, text, Duration::ZERO)
        .await
        .map(drop)
}

pub(in crate::system) async fn test(
    c: &Runtime,
    recipient: &str,
    public_url: &str,
) -> Result<(), &'static str> {
    let body = format!(
        "这是一封 Astering 测试邮件。\nThis is a test email from Astering.\n\n{public_url}"
    );
    tokio::time::timeout(
        Duration::from_secs(25),
        send(c, recipient, "Test from Astering", &body),
    )
    .await
    .map_err(|_| "timeout")?
}

pub(in crate::system) async fn check(c: &Runtime) -> Result<(), &'static str> {
    tokio::time::timeout(Duration::from_secs(25), session::check(c))
        .await
        .map_err(|_| "timeout")?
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
