use super::*;
const GAP: f64 = 0.01;
const STRIDE: f64 = 65536.;

pub(super) struct Plan {
    pub expected: Vec<i64>,
    pub changes: Vec<(i64, f64)>,
    pub repair: bool,
}

fn gap(rest: &[Record], i: usize, n: usize) -> Option<Vec<f64>> {
    let left = i.checked_sub(1).map_or(0., |j| rest[j].position());
    let right = rest
        .get(i)
        .map_or(left + (n + 1) as f64 * STRIDE, |r| r.position());
    let step = (right - left) / (n + 1) as f64;
    if !step.is_finite() || step < GAP {
        return None;
    }
    let mut prev = left;
    let mut next = Vec::with_capacity(n);
    for j in 1..=n {
        let value = left + (j as f64) * step;
        if !value.is_finite() || value - prev < GAP || right - value < GAP {
            return None;
        }
        next.push(value);
        prev = value;
    }
    Some(next)
}

pub(super) fn plan(s: &Snapshot, c: &Change) -> Result<Plan> {
    if c.order_version != s.version {
        return Err(Problem::conflict());
    }
    let selected: HashSet<_> = c.task_ids.iter().copied().collect();
    if selected.len() != c.task_ids.len() || selected.iter().any(|id| *id < 1) {
        return Err(invalid());
    }
    let mut expected: Vec<_> = s
        .visible
        .iter()
        .copied()
        .filter(|id| !selected.contains(id))
        .collect();
    if expected.len() + selected.len() != s.visible.len() {
        return Err(Problem::conflict());
    }
    let at = (0..=expected.len())
        .find(|&at| {
            let left = at.checked_sub(1).map_or(0, |i| expected[i]);
            left == c.after_task_id
                && expected.get(at).copied().unwrap_or_default() == c.before_task_id
        })
        .ok_or_else(Problem::conflict)?;
    expected.splice(at..at, c.task_ids.iter().copied());

    // Hidden and neighbouring columns share a position scale. Preserve their
    // relative order and use the actual gap in the full underlying sequence.
    let mut moved = BTreeMap::new();
    let mut rest = Vec::with_capacity(s.records.len());
    let mut first = None;
    let mut prev = 0.;
    let mut repair = false;
    for &r in &s.records {
        repair |= r.position() - prev < GAP;
        prev = r.position();
        if selected.contains(&r.id) {
            first.get_or_insert(rest.len());
            moved.insert(r.id, r);
        } else {
            rest.push(r)
        }
    }
    let index = if c.before_task_id != 0 {
        rest.iter().position(|r| r.id == c.before_task_id)
    } else if c.after_task_id != 0 {
        rest.iter()
            .position(|r| r.id == c.after_task_id)
            .map(|i| i + 1)
    } else {
        first
    }
    .ok_or_else(Problem::conflict)?;
    let proposed = gap(&rest, index, c.task_ids.len());
    repair |= proposed.is_none();
    let mut changes = Vec::new();
    if repair {
        rest.splice(index..index, c.task_ids.iter().map(|id| moved[id]));
        for (i, r) in rest.iter().enumerate() {
            let pos = (i + 1) as f64 * STRIDE;
            if r.pos != Some(pos) {
                changes.push((r.id, pos))
            }
        }
    } else if let Some(proposed) = proposed {
        for (&id, pos) in c.task_ids.iter().zip(proposed) {
            if moved[&id].pos != Some(pos) {
                changes.push((id, pos))
            }
        }
    }
    Ok(Plan {
        changes,
        expected,
        repair,
    })
}
