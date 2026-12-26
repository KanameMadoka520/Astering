use super::rules::{Row, Target};
use super::*;
use std::fmt::Write as _;
use zeroize::Zeroizing;

pub(super) struct Letter {
    pub address: Zeroizing<String>,
    pub subject: &'static str,
    pub text: Zeroizing<String>,
}
fn phrase(zh: bool, cn: &'static str, en: &'static str) -> &'static str {
    if zh { cn } else { en }
}
pub(super) fn clean(input: &str, limit: usize) -> String {
    let mut chars = input.chars().filter(|c| {
        !c.is_control() && !matches!(c,'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}')
    });
    let mut text = chars.by_ref().take(limit).collect::<String>();
    if chars.next().is_some() {
        text.push('…')
    }
    text
}
impl Letter {
    fn new(target: &Target, subject: &'static str, text: String) -> Self {
        Self {
            address: Zeroizing::new(target.email.clone()),
            subject,
            text: Zeroizing::new(text),
        }
    }
    pub fn event(base: &str, target: &Target, event: &Event, tz: Tz) -> Option<Self> {
        let zh = target.zh();
        let data = &event.notification;
        let heading = atom::title_for(event, zh, target.id)?;
        let mut text = clean(&heading, 512);
        let base = base.trim_end_matches('/');
        let subject = match event.name.as_str() {
            "task.reminder" => phrase(zh, "任务提醒", "Task reminder"),
            "task.mentioned" => phrase(zh, "任务中提到了你", "Task mention"),
            "task.comment" => phrase(zh, "任务有新评论", "Task comment"),
            "task.assigned" => phrase(zh, "任务指派", "Task assignment"),
            "task.deleted" => phrase(zh, "任务已删除", "Task deleted"),
            "task.created" => phrase(zh, "已创建任务", "Task created"),
            "team.member.added" => phrase(zh, "你已加入团队", "Team membership"),
            "project.created" => phrase(zh, "已创建项目", "Project created"),
            _ => return None,
        };
        let link = match event.name.as_str() {
            "task.deleted" | "project.created" => {
                format!("projects/{}", data["project"]["id"].as_i64()?)
            }
            "team.member.added" => "teams".to_owned(),
            _ => format!("tasks/{}", data["task"]["id"].as_i64()?),
        };
        if event.name == "task.reminder" {
            if let Some(at) = data["reminder_trigger_at"]
                .as_str()
                .and_then(|v| DateTime::parse_from_rfc3339(v).ok())
            {
                let _ = write!(
                    text,
                    "\n{} · {}",
                    at.with_timezone(&tz).format("%Y-%m-%d %H:%M"),
                    tz
                );
            }
        } else if matches!(
            event.name.as_str(),
            "task.created" | "task.deleted" | "task.comment"
        ) {
            let actor = &data["doer"];
            if let Some(name) = actor["name"]
                .as_str()
                .filter(|s| !s.is_empty())
                .or_else(|| actor["username"].as_str())
            {
                let _ = write!(
                    text,
                    "\n{} · {}",
                    phrase(zh, "操作人", "Actor"),
                    clean(name, 120)
                );
            }
        }
        let _ = write!(
            text,
            "\n\n{base}/{link}\n\n{} · {base}/user/settings/general",
            phrase(zh, "通知偏好", "Notification preferences")
        );
        Some(Self::new(target, subject, text))
    }
    pub fn summary(base: &str, target: &Target, rows: &[Row], tz: Tz) -> Option<Self> {
        if rows.is_empty() {
            return None;
        }
        let zh = target.zh();
        let base = base.trim_end_matches('/');
        let mut text = if zh {
            format!("{} 项任务已逾期 · {}", rows.len(), tz)
        } else {
            format!("{} overdue · {}", rows.len(), tz)
        };
        for assigned in [true, false] {
            let mut heading = false;
            for row in rows.iter().take(200).filter(|r| r.assigned == assigned) {
                if !heading {
                    let label = if assigned {
                        phrase(zh, "分配给我", "Assigned to me")
                    } else {
                        phrase(zh, "我创建或关注的任务", "Created or followed")
                    };
                    let _ = write!(text, "\n\n{label}");
                    heading = true
                }
                let when = row
                    .due_date
                    .and_utc()
                    .with_timezone(&tz)
                    .format("%m-%d %H:%M");
                let _ = write!(
                    text,
                    "\n{when} · {} · {}\n{base}/tasks/{}",
                    clean(&row.title, 100),
                    clean(&row.project, 60),
                    row.id
                );
            }
        }
        if rows.len() > 200 {
            let _ = write!(
                text,
                "\n\n{}",
                phrase(
                    zh,
                    "邮件仅列出最早到期的 200 项。",
                    "This email lists the first 200 by due date."
                )
            );
        }
        let _ = write!(
            text,
            "\n\n{base}/tasks/by/upcoming\n\n{} · {base}/user/settings/general",
            phrase(zh, "提醒偏好", "Reminder preferences")
        );
        Some(Self::new(
            target,
            phrase(zh, "逾期任务汇总", "Overdue tasks"),
            text,
        ))
    }
}
