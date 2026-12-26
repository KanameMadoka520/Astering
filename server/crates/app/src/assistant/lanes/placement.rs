use super::*;

/// Position is computed from an existing neighbour, never a float supplied
/// by a model. A tie must not silently change another column's position.
pub(super) struct Position {
    pub value: Option<f64>,
    pub index: usize,
}
impl Position {
    pub fn new(rows: &[Value], moving: Option<i64>, after: Option<i64>) -> ToolResult<Self> {
        let mut rest = Vec::new();
        for row in rows {
            let id = number(row, "id")?;
            if moving != Some(id) {
                rest.push((id, row["position"].as_f64().ok_or(ToolError::Conflict)?))
            }
        }
        let index = match after {
            None => rest.len(),
            Some(0) => 0,
            Some(i) if Some(i) == moving => return Err(ToolError::Invalid),
            Some(i) => {
                rest.iter()
                    .position(|(id, _)| *id == i)
                    .ok_or(ToolError::Missing)?
                    + 1
            }
        };
        if moving.is_some() && moving == rows.get(index).and_then(|row| row["id"].as_i64()) {
            return Ok(Self { value: None, index });
        }
        let left = index.checked_sub(1).map(|i| rest[i].1);
        let right = rest.get(index).map(|(_, n)| *n);
        let mid = match (left, right) {
            (None, None) => 0.,
            (None, Some(end)) => end / 2.,
            (Some(start), None) => start + 65536.,
            (Some(start), Some(end)) => start.midpoint(end),
        };
        if !mid.is_finite()
            || mid < 0.
            || left.is_some_and(|x| mid <= x)
            || right.is_some_and(|x| mid >= x)
        {
            return Err(ToolError::Conflict);
        }
        Ok(Self {
            value: Some(mid),
            index,
        })
    }
}
#[test]
fn anchor_is_an_id_and_ties_never_move_other_columns() {
    let rows = vec![
        json!({"id":8,"position":0}),
        json!({"id":9,"position":0}),
        json!({"id":12,"position":10}),
    ];
    assert!(Position::new(&rows, Some(12), Some(12)).is_err());
    assert!(Position::new(&rows, None, Some(11)).is_err());
    assert!(Position::new(&rows, None, Some(0)).is_err());
    assert!(Position::new(&rows, Some(12), Some(8)).is_err());
    assert_eq!(Position::new(&rows, Some(9), Some(8)).unwrap().value, None);
    assert_eq!(Position::new(&rows, None, Some(9)).unwrap().value, Some(5.));
    let last = Position::new(&rows, None, None).unwrap();
    assert_eq!(last.index, 3);
    assert_eq!(last.value, Some(65546.));
}
