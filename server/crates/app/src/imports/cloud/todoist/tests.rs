//! Entirely synthetic projection of the two historical API shapes. Every
//! test asserts the next request, including the cursor, before replying.
use super::*;
use serde_json::json;

#[derive(Default)]
struct Fixture {
    legacy: bool,
    attachments: usize,
    detail_calls: usize,
    windows: Vec<(DateTime<Utc>, DateTime<Utc>)>,
}
impl Api for Fixture {
    async fn initial(&mut self, form: &[(&str, &str)]) -> Result<Cloud> {
        assert_eq!(
            form,
            &[("sync_token", "*"), ("resource_types", r#"["all"]"#)]
        );
        Ok(serde_json::from_value(json!({
            "user":{"joined_at":"2026-01-01T00:00:00Z"},
            "projects":[{"id":"P1","name":"Root","color":"red"},{"id":"P2","name":"New","parent_id":"P1"}],
            "sections":[{"id":"B","name":"Today","project_id":"P2"}],
            "items":[{"id":"sub","project_id":"P2","content":"Step","parent_id":"top","section_id":"B","labels":["red"],
                      "due":{"date":"2026-09-10","string":"every other week at 8","is_recurring":true}},
                     {"id":"top","project_id":"P1","content":"Main"}],
            "labels":[{"name":"red","color":"red"}],
            "reminders":[{"item_id":"sub","mm_offset":10}],
            "notes":[{"item_id":"sub","content":"note","file_attachment":{"file_name":"A.txt","file_url":"https://files.invalid/one"}},
                     {"item_id":"top","content":"mail","file_attachment":{"file_name":"B.txt","file_url":"mail-opaque-id"}}],
            "project_notes":[{"project_id":"P2","content":"Source"}]
        })).unwrap())
    }
    async fn get<T: DeserializeOwned + Send>(
        &mut self,
        path: &str,
        query: &[(&str, &str)],
    ) -> Result<T> {
        let fields = query.iter().copied().collect::<HashMap<_, _>>();
        let cursor = fields.get("cursor").copied();
        let data = match path {
            "projects/archived" => {
                assert_eq!(fields["limit"], "200");
                match cursor {
                    None => json!({"results":[{"id":"Old","name":"Closed"}],"next_cursor":"arc"}),
                    Some("arc") => json!({"results":[],"next_cursor":null}),
                    _ => panic!("unexpected archive cursor"),
                }
            }
            "projects/Old/full" => {
                json!({"items":[{"id":"old-task","project_id":"Old","content":"Old task"}]})
            }
            "tasks/completed/by_completion_date" if self.legacy => {
                return Err(Problem::Request(StatusCode::NOT_FOUND, 0, "Legacy"));
            }
            "tasks/completed/by_completion_date" => {
                let since: DateTime<Utc> = fields["since"].parse().unwrap();
                let until: DateTime<Utc> = fields["until"].parse().unwrap();
                assert!(since < until && until - since <= Duration::days(89));
                assert_eq!(fields["limit"], "200");
                if cursor.is_none() {
                    self.windows.push((since, until));
                }
                if self.windows.len() == 1 {
                    if cursor.is_none() {
                        json!({"items":[{"id":"done","project_id":"P2","content":"Closed","completed_at":"2026-02-01T00:00:00Z"}],"next_cursor":"more"})
                    } else {
                        assert_eq!(cursor, Some("more"));
                        json!({"items":[{"id":"sub","project_id":"P2","content":"Last week","completed_at":"2026-02-03T00:00:00Z"}]})
                    }
                } else {
                    json!({"items":[],"next_cursor":null})
                }
            }
            "tasks/completed" if cursor.is_none() => json!({
                "projects":{"gone":{"is_deleted":true}},
                "items":[{"task_id":"r","project_id":"gone"},{"task_id":"done","project_id":"P2","completed_at":"2026-01-03T00:00:00Z"}],"next_cursor":"events"
            }),
            "tasks/completed" => {
                assert_eq!(cursor, Some("events"));
                json!({"items":[{"task_id":"done","project_id":"P2","completed_at":"2026-02-01T00:00:00Z"}]})
            }
            "tasks/done" => {
                self.detail_calls += 1;
                json!({"id":"done","project_id":"P2","content":"Closed"})
            }
            _ => panic!("unexpected request"),
        };
        Ok(serde_json::from_value::<T>(data).unwrap())
    }
    async fn attachment(&mut self, url: &str) -> Result<Vec<u8>> {
        assert_eq!(url, "https://files.invalid/one");
        self.attachments += 1;
        Ok(b"remote-file".to_vec())
    }
}
#[tokio::test]
async fn active_archived_completed_and_related() {
    for legacy in [true, false] {
        let mut api = Fixture {
            legacy,
            ..Default::default()
        };
        let end = "2026-07-07T06:00:00Z".parse().unwrap();
        let projects = collect(&mut api, end).await.unwrap();
        assert_eq!(api.attachments, 1);
        assert_eq!(api.detail_calls, usize::from(legacy));
        if !legacy {
            assert_eq!(api.windows.len(), 3);
            assert!(api.windows.windows(2).all(|p| p[0].1 == p[1].0));
            assert_eq!(api.windows.last().unwrap().1, end);
        }
        assert_eq!(projects.len(), 4);
        assert!(projects[3].archived);
        assert_eq!(projects[3].tasks[0].title, "Old task");
        let p = &projects[2];
        assert_eq!(p.parent, Some(projects[1].id));
        assert_eq!(p.description, "Source");
        assert_eq!(p.tasks.len(), 2);
        let sub = &p.tasks[0];
        assert!(!sub.done);
        assert_eq!(sub.parent, Some(projects[1].tasks[0].id));
        assert_eq!(sub.parent_project, Some(projects[1].id));
        assert_eq!(sub.labels[0].color, "db4035");
        assert_eq!(sub.reminders[0].relative_period, -600);
        assert_eq!(sub.bucket, Some(0));
        assert_eq!(sub.repeat_after, 14 * 86400);
        assert_eq!(sub.attachments[0].data, b"remote-file");
        assert_eq!(sub.due.unwrap().to_rfc3339(), "2026-09-10T23:59:00+00:00");
        assert!(p.tasks[1].done);
        assert_eq!(
            p.tasks[1].done_at.unwrap().to_rfc3339(),
            "2026-02-01T00:00:00+00:00"
        );
    }
}
#[test]
fn repeated_cursors_and_unsafe_segments_stop() {
    let mut c = Cursor::default();
    assert!(c.step(Some("A".into())).unwrap());
    assert!(c.step(Some("A".into())).is_err());
    assert!(segment("a/b").is_err());
    assert!(segment("..").is_err());
    let mut budget = Budget::default();
    assert!(budget.charge(LIMIT + 1).is_err());
}
