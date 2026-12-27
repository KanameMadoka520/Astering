use super::*;
use crate::mutations::color_valid;
use std::collections::VecDeque;
fn normalize(value: &mut String) -> Result<()> {
    *value = value
        .strip_prefix('#')
        .unwrap_or(value)
        .to_ascii_lowercase();
    if color_valid(value) {
        Ok(())
    } else {
        Err(Problem::invalid())
    }
}
fn valid_title(title: &str, n: usize) -> bool {
    !title.trim().is_empty() && !title.contains('\0') && title.chars().count() <= n
}

pub(super) fn prepare(mut projects: Vec<Project>, limit: usize) -> Result<Vec<Project>> {
    let mut sanitizer = crate::mutations::checklists();
    sanitizer.add_tag_attributes("img", ["data-src", "title"]);
    let clean = |body: &mut String| -> Result<()> {
        if body.is_empty() {
            return Ok(());
        }
        if body.len() > 1_000_000 || body.contains('\0') {
            return Err(Problem::invalid());
        }
        *body = sanitizer.clean(body).to_string();
        Ok(())
    };
    let mut tasks = HashMap::<TaskKey, Option<TaskKey>>::new();
    let mut children = HashMap::<i64, Vec<i64>>::new();
    let mut queue = VecDeque::new();
    let mut pending = BTreeMap::new();
    let mut count = projects.len();
    for mut p in projects.drain(..) {
        count += p.tasks.len() + p.buckets.len();
        if !valid_title(&p.title, 250) || p.buckets.iter().any(|name| !valid_title(name, 250)) {
            return Err(Problem::invalid());
        }
        normalize(&mut p.hex_color)?;
        if let Some(parent) = p.parent {
            children.entry(parent).or_default().push(p.id);
        } else {
            queue.push_back((p.id, 0u16));
        }
        p.tasks.sort_by(|a, b| a.position.total_cmp(&b.position));
        for t in &mut p.tasks {
            count += t.attachments.len()
                + t.comments.len()
                + t.labels.len()
                + t.reminders.len()
                + usize::from(t.reminder_at.is_some())
                + usize::from(t.reminder.is_some())
                + usize::from(t.parent.is_some());
            if count > limit {
                return Err(crate::imports::limits::ITEMS);
            }
            normalize(&mut t.hex_color)?;
            if t.reminders.len() > 1024
                || !valid_title(&t.title, 65536)
                || !t.position.is_finite()
                || !(0..=5).contains(&t.priority)
                || !(0.0..=1.0).contains(&t.percent_done)
                || t.bucket.is_some_and(|idx| idx >= p.buckets.len())
                || t.reminder
                    .is_some_and(|secs| secs.unsigned_abs() > 315_360_000 || t.due.is_none())
            {
                return Err(Problem::invalid());
            }
            for label in &mut t.labels {
                normalize(&mut label.color)?;
                if !valid_title(&label.title, 250) {
                    return Err(Problem::invalid());
                }
            }
            clean(&mut t.description)?;
            for comment in &mut t.comments {
                clean(&mut comment.text)?;
            }
            let key = (p.id, t.id);
            let parent = t.parent.map(|id| (t.parent_project.unwrap_or(p.id), id));
            if tasks.insert(key, parent).is_some() {
                return Err(Problem::invalid());
            }
        }
        if count > limit {
            return Err(crate::imports::limits::ITEMS);
        }
        if count > 500_000 || pending.insert(p.id, p).is_some() {
            return Err(Problem::invalid());
        }
    }
    // Iterative traversal remains linear for deep task trees, without
    // recursion or guessing whether a parent appears before the child.
    let mut done = HashSet::new();
    for &start in tasks.keys() {
        if done.contains(&start) {
            continue;
        }
        let mut seen = HashSet::new();
        let mut next = Some(start);
        while let Some(node) = next {
            if done.contains(&node) {
                break;
            }
            if !seen.insert(node) {
                return Err(Problem::invalid());
            }
            next = *tasks.get(&node).ok_or_else(Problem::invalid)?;
        }
        done.extend(seen);
    }
    while let Some((id, depth)) = queue.pop_front() {
        if depth > 256 {
            return Err(Problem::invalid());
        }
        projects.push(pending.remove(&id).ok_or_else(Problem::invalid)?);
        if let Some(nodes) = children.remove(&id) {
            queue.extend(nodes.into_iter().map(|p| (p, depth + 1)));
        }
    }
    if !pending.is_empty() {
        return Err(Problem::invalid());
    }
    Ok(projects)
}
