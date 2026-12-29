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
    let mut tasks = HashSet::new();
    let mut parents = HashSet::new();
    let mut children = HashMap::<i64, Vec<i64>>::new();
    let mut queue = VecDeque::new();
    let mut pending = BTreeMap::new();
    let mut count = projects.len();
    for mut p in projects.drain(..) {
        count += p.tasks.len() + p.buckets.len();
        if let Some(layout) = &p.layout {
            // A sparse archive must not manufacture unbounded view × task
            // rows. Charge the actual expansion, including missing ranks.
            for view in &layout.views {
                count = count.saturating_add(1 + view.buckets.len() + p.tasks.len());
            }
        }
        if !valid_title(&p.title, 250) || p.buckets.iter().any(|name| !valid_title(name, 250)) {
            return Err(Problem::invalid());
        }
        normalize(&mut p.hex_color)?;
        if let Some(parent) = p.parent {
            children.entry(parent).or_default().push(p.id);
        } else {
            queue.push_back((p.id, 0u16));
        }
        order_tasks(&mut p.tasks);
        for t in &mut p.tasks {
            count += t.attachments.len()
                + t.comments.len()
                + t.labels.len()
                + t.reminders.len()
                + t.routine.as_ref().map_or(0, |row| row.count())
                + t.relations.len()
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
                // .81 stores signed numeric priorities outside the UI presets.
                || (t.routine.as_ref().is_some_and(|r| r.enabled())
                    && (t.done || t.repeat_after != 0 || t.repeat_mode != 0))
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
            if !tasks.insert(key) {
                return Err(Problem::invalid());
            }
            if let Some(parent) = t.parent {
                parents.insert((key, (t.parent_project.unwrap_or(p.id), parent)));
            }
            for edge in &t.relations {
                match edge.kind {
                    "parenttask" => {
                        parents.insert((key, edge.target));
                    }
                    "subtask" => {
                        parents.insert((edge.target, key));
                    }
                    _ => {}
                }
            }
        }
        if count > limit {
            return Err(crate::imports::limits::ITEMS);
        }
        if count > 500_000 || pending.insert(p.id, p).is_some() {
            return Err(Problem::invalid());
        }
    }
    check_parents(&tasks, parents)?;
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

/// Keep all distinct readable numbers, including gaps in older backups.
/// A missing/duplicate index must not renumber the rest of the project.
/// Rows are paired with RETURNING results sorted by the final number.
fn order_tasks(tasks: &mut [Task]) {
    let mut used = HashSet::new();
    let mut needs_number = false;
    for task in tasks.iter_mut() {
        if !task.index.is_some_and(|i| i > 0 && used.insert(i)) {
            task.index = None;
            needs_number = true;
        }
    }
    if needs_number {
        tasks.sort_by(|a, b| a.position.total_cmp(&b.position));
        if used.is_empty() {
            // External imports without task numbers use row order.
            return;
        }
        let mut free = 1;
        for task in tasks.iter_mut().filter(|t| t.index.is_none()) {
            while used.contains(&free) {
                free += 1;
            }
            task.index = Some(free);
            free += 1;
        }
    }
    tasks.sort_unstable_by_key(|t| t.index);
}

// A child with two parents becomes reachable only after both are processed.
// This also catches a cycle along a secondary parent in an archived graph.
fn check_parents(tasks: &HashSet<TaskKey>, edges: HashSet<(TaskKey, TaskKey)>) -> Result<()> {
    let mut children = HashMap::<TaskKey, Vec<TaskKey>>::new();
    let mut remaining = HashMap::<TaskKey, usize>::new();
    for (child, parent) in edges {
        if !tasks.contains(&child) || !tasks.contains(&parent) {
            return Err(Problem::invalid());
        }
        children.entry(parent).or_default().push(child);
        *remaining.entry(child).or_default() += 1;
    }
    let mut ready = tasks
        .iter()
        .copied()
        .filter(|task| !remaining.contains_key(task))
        .collect::<Vec<_>>();
    while let Some(task) = ready.pop() {
        for child in children.remove(&task).into_iter().flatten() {
            let parents = remaining.get_mut(&child).ok_or_else(Problem::invalid)?;
            *parents -= 1;
            if *parents == 0 {
                remaining.remove(&child);
                ready.push(child);
            }
        }
    }
    if !remaining.is_empty() {
        return Err(Problem::invalid());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fill_only_missing_numbers_without_changing_existing_cards() {
        let mut tasks: Vec<_> = [Some(42), None, Some(7), Some(7), Some(1), Some(0)]
            .into_iter()
            .enumerate()
            .map(|(i, index)| Task {
                id: i as i64,
                position: -(i as f64),
                index,
                ..Task::default()
            })
            .collect();
        order_tasks(&mut tasks);
        assert_eq!(
            tasks
                .iter()
                .map(|t| (t.id, t.index.unwrap()))
                .collect::<Vec<_>>(),
            vec![(4, 1), (5, 2), (3, 3), (1, 4), (2, 7), (0, 42)]
        );
    }

    #[test]
    fn multiple_parents_are_valid_but_secondary_parent_cycles_are_not() {
        let (a, b, c) = ((1, 21), (1, 22), (2, 23));
        let tasks = HashSet::from([a, b, c]);
        assert!(check_parents(&tasks, HashSet::from([(b, a), (b, c)])).is_ok());
        assert!(check_parents(&tasks, HashSet::from([(b, a), (b, c), (c, b)])).is_err());
        assert!(check_parents(&tasks, HashSet::from([(b, (3, 24))])).is_err());
    }
}
