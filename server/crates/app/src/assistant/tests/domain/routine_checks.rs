use super::*;

pub(super) async fn run(app: Application) {
    use chrono::Datelike;
    let Lab {
        app,
        owner,
        reader,
        visitor,
        token,
        task,
        project,
        ..
    } = lab(app).await;
    let chat = Chat::new(&app, &token).await;
    let key = json!({"id":task});
    let current = invoke(&app, &reader, "get_task_routine", key.clone())
        .await
        .unwrap();
    assert_eq!(current["enabled"], false);
    assert!(
        invoke(&app, &visitor, "get_task_routine", key.clone())
            .await
            .is_err()
    );
    let mut schedule = json!({"id":task,"revision":current["revision"],"enabled":true,"paused":false,"timezone":"Asia/Shanghai","period":"weekly","week_start":1,"month_day":1,"reset_hour":4,"reset_minute":15,"target":12,"unit":"次"});
    assert!(
        invoke(&app, &reader, "configure_task_routine", schedule.clone())
            .await
            .is_err()
    );
    let start = chat
        .dispatch(
            "configure_task_routine",
            schedule.clone(),
            json!({"write_project_ids":[project]}),
            "completed",
        )
        .await;
    let configured = reply(&start);
    verified(&start);
    assert_eq!(configured["routine"]["target"], 12);
    assert!(
        invoke(&app, &owner, "configure_task_routine", schedule.clone())
            .await
            .is_err()
    );
    let view = invoke(&app, &reader, "get_task_routine", key.clone())
        .await
        .unwrap();
    let task_details = invoke(&app, &reader, "get_task", key.clone())
        .await
        .unwrap();
    assert_eq!(task_details["routine"]["target"], 12);
    let list = invoke(
        &app,
        &reader,
        "list_tasks",
        json!({"project_id":project,"query":"测绘"}),
    )
    .await
    .unwrap();
    assert_eq!(list["items"][0]["routine"]["date"], view["date"]);
    let date = view["date"].as_str().unwrap();
    let rev = view["revision"].as_i64().unwrap();
    let partial = json!({"id":task,"revision":rev,"date":date,"amount":3});
    let check = json!({"id":task,"revision":rev,"date":date,"completed":true});
    let call = request("check_in_task_routine", check.clone());
    let pending = app.prepare(&owner, &call).await.unwrap();
    for _ in 0..2 {
        let updated = invoke(&app, &owner, "set_task_routine_progress", partial.clone())
            .await
            .unwrap();
        assert_eq!(updated["routine"]["current_amount"], 3);
    }
    assert!(
        app.execute(&owner, &call, &pending, Uuid::new_v4())
            .await
            .is_err()
    );
    let complete = invoke(&app, &owner, "check_in_task_routine", check.clone())
        .await
        .unwrap();
    assert_eq!(complete["routine"]["completed_period"], true);
    assert_eq!(complete["routine"]["current_amount"], 12);
    assert_eq!(complete["done"], false);
    let civil = date.parse::<chrono::NaiveDate>().unwrap();
    let query = json!({"id":task,"month":civil.month(),"year":civil.year()});
    let history = invoke(&app, &reader, "get_task_routine_history", query.clone())
        .await
        .unwrap();
    assert_eq!(history["total_checkins"], 1);
    assert!(
        invoke(&app, &visitor, "get_task_routine_history", query)
            .await
            .is_err()
    );
    schedule["revision"] = rev.into();
    schedule["paused"] = true.into();
    let paused = invoke(&app, &owner, "configure_task_routine", schedule)
        .await
        .unwrap();
    let invalid =
        json!({"id":task,"date":date,"revision":paused["routine"]["revision"],"amount":3});
    assert!(
        invoke(&app, &owner, "set_task_routine_progress", invalid)
            .await
            .is_err()
    );
}
