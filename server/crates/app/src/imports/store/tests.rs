use super::*;
use crate::{
    imports::{claim, extras::Extras, sources::*},
    live::tests::{install_domains, isolated, user},
};
use axum::http::{HeaderMap, header};
use serde_json::Value;

fn projects() -> Vec<Project> {
    let mut image = std::io::Cursor::new(Vec::new());
    image::DynamicImage::new_rgba8(8, 8)
        .write_to(&mut image, image::ImageFormat::Png)
        .unwrap();
    let media = || Attachment {
        id: Some(700),
        name: "portrait.png".into(),
        data: image.get_ref().clone(),
        cover: true,
        ..Default::default()
    };
    let child = Task {
        id: 520,
        parent: Some(519),
        parent_project: Some(171),
        title: "Child".into(),
        bucket: Some(1),
        description:
            "<p>First</p><img src=\"/api/v2/tasks/520/attachments/700\"><script>remove()</script>"
                .into(),
        comments: vec![Comment {
            text: "<p>Hi</p><img src=\"/api/v2/tasks/520/attachments/700\">".into(),
            created: None,
        }],
        labels: vec![Label {
            id: Some(41),
            title: "Route".into(),
            color: "#AABB11".into(),
        }],
        due: Some("2027-01-03T02:03:00Z".parse().unwrap()),
        repeat_after: 86400,
        reminder: Some(-300),
        reminder_at: Some("2027-01-01T04:05:00Z".parse().unwrap()),
        attachments: vec![media()],
        ..Default::default()
    };
    vec![
        Project {
            id: 172,
            title: "Station".into(),
            parent: Some(171),
            buckets: vec!["One".into(), "Two".into()],
            background: Some(media()),
            tasks: vec![child],
            ..Default::default()
        },
        Project {
            id: 171,
            title: "Root".into(),
            tasks: vec![Task {
                id: 519,
                title: "Parent".into(),
                ..Default::default()
            }],
            ..Default::default()
        },
    ]
}
fn extras() -> Extras {
    let mut e = Extras::default();
    e.add("notes/500/note.json",br#"{"id":500,"owner_id":94,"title":"Source","content":"one line","pinned":true,"segment_count":1}"#).unwrap();
    e.add("notes/500/transcript.jsonl",br#"{"note_id":500,"client_id":"dc7c922b-707b-475b-bf77-d8fc020bc7f4","text":"one line","start_ms":0,"end_ms":3500,"timezone":"Asia/Shanghai","captured_at":"2026-03-01T10:20:30Z","append_to_article":true,"article_appended":true}"#).unwrap();
    e.add("filters.json",br#"[{"id":681,"title":"Station filter","filters":{"filter":"project_id = 172 && labels = 41 && id = 520"}}]"#).unwrap();
    e
}
#[test]
fn rejects_missing_parents_and_cycles() {
    let mut p = projects();
    p[1].parent = Some(172);
    assert!(validate::prepare(p,100_000).is_err());
    let mut p = projects();
    p[1].tasks[0].parent = Some(520);
    p[1].tasks[0].parent_project = Some(172);
    assert!(validate::prepare(p,100_000).is_err());
    let mut p = projects();
    p[0].tasks[0].parent = Some(1);
    assert!(validate::prepare(p,100_000).is_err());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "uses the isolated conversations database and temporary files"]
async fn atomic_import() {
    isolated(|app|async move{
        install_domains(&app).await;
        let token=user(&app.0.pool,&app.routes(),72).await;
        let mut headers=HeaderMap::new();
        headers.insert(header::AUTHORIZATION,token.parse().unwrap());
        let actor=AccountActor::Human(crate::Actor(app.0.auth.authenticate(&headers).await.unwrap()));
        let run=claim(&app,actor.id(),"vikunja-file").await.unwrap();
        // Last-step ownership mismatch must undo every row and staged file.
        let result=write(&app,&actor,projects(),run+1,extras(),true).await;
        assert!(matches!(result,Err(Problem::Request(axum::http::StatusCode::FORBIDDEN,..))),"{result:?}");
        let count:i64=sqlx::query_scalar("SELECT (SELECT count(*) FROM files)+(SELECT count(*) FROM projects)+(SELECT count(*) FROM aster_notes)+(SELECT count(*) FROM saved_filters)").fetch_one(&app.0.pool).await.unwrap();
        assert_eq!(count,0);
        write(&app,&actor,projects(),run,extras(),true).await.unwrap();
        let db=&app.0.pool;
        let (p,t,body,cover,owner,branch,label):(i64,i64,String,i64,i64,bool,i64)=sqlx::query_as(
            "SELECT p.id,t.id,t.description,t.cover_image_attachment_id,p.owner_id,p.parent_project_id IS NOT NULL AND p.background_file_id>0,l.label_id
            FROM tasks t JOIN projects p ON t.project_id=p.id JOIN label_tasks l ON l.task_id=t.id WHERE t.title='Child'").fetch_one(db).await.unwrap();
        let path=format!("/api/v2/tasks/{t}/attachments/{cover}");
        assert!(body.contains(&path) && !body.contains("script") && cover>0 && branch && owner==actor.id());
        let msg:String=sqlx::query_scalar("SELECT comment FROM task_comments WHERE task_id=$1").bind(t).fetch_one(db).await.unwrap();
        assert!(msg.contains(&path));
        let filters:Value=sqlx::query_scalar("SELECT filters FROM saved_filters WHERE owner_id=$1").bind(owner).fetch_one(db).await.unwrap();
        let q=filters["filter"].as_str().unwrap();
        assert!(q.contains(&format!("project_id = {p}")) && q.contains(&format!("labels = {label}")) && q.ends_with(&format!("id = {t}")));
        let checks:(i64,i64,i64,i64,i64,String)=sqlx::query_as(
            "SELECT (SELECT count(*) FROM task_relations),(SELECT count(*) FROM task_reminders),
            (SELECT count(*) FROM task_positions p JOIN project_views v ON v.id=p.project_view_id WHERE project_id>0),
            (SELECT count(*) FROM task_buckets tb JOIN buckets b ON b.id=tb.bucket_id WHERE b.title='Two'),
            (SELECT count(*) FROM drive_files WHERE owner_id=$1),
            (SELECT content FROM aster_notes WHERE owner_id=$1 AND segment_count=1 AND transcript_bytes=8 AND pinned)").bind(owner).fetch_one(db).await.unwrap();
        assert_eq!(checks,(2,2,8,1,2,"one line".into()));
        let done:bool=sqlx::query_scalar("SELECT finished_at IS NOT NULL AND active_user_id IS NULL FROM migration_status WHERE id=$1").bind(run).fetch_one(db).await.unwrap();
        assert!(done);
    }).await;
}
