use super::*;
fn report(l: &Lab) -> ArchiveAudit {
    inspect_archive(l.0.path(), SECRET, &[A.0]).unwrap()
}

#[test]
fn encrypted_inventory_is_read_only_scoped_and_fail_closed() {
    let lab = Lab::new();
    assert!(report(&lab).clean());
    assert_eq!(fs::read_dir(lab.0.path()).unwrap().count(), 0);
    lab.write(A, CHAT, &example(CHAT));
    let f = lab.files(A);
    f.save_mcp(b"{}".to_vec(), || Ok(())).unwrap();
    f.save_book(br#"{"schema":1,"items":[]}"#.to_vec(), || Ok(()))
        .unwrap();
    let settings = Files::settings(lab.0.path(), &lab.1.0.key, A, true).unwrap();
    settings
        .save_settings(br#"{"api_key":"never-export"}"#.to_vec(), || Ok(()))
        .unwrap();
    let before = fs::read_dir(lab.account(A)).unwrap().count();
    let x = report(&lab);
    assert!(x.clean());
    assert_eq!(
        (
            x.settings,
            x.mcp_settings,
            x.automation_books,
            x.conversations,
            x.turns
        ),
        (1, 1, 1, 1, 2)
    );
    assert!(!serde_json::to_string(&x).unwrap().contains("never-export"));
    assert_eq!(fs::read_dir(lab.account(A)).unwrap().count(), before);
    assert_eq!(
        inspect_archive(lab.0.path(), "another secret", &[A.0])
            .unwrap()
            .unreadable,
        4
    );
    assert_eq!(
        inspect_archive(lab.0.path(), SECRET, &[])
            .unwrap()
            .unknown_owner,
        2
    );
    f.save_mcp(b"[]".to_vec(), || Ok(())).unwrap();
    f.save_book(br#"{"schema":99,"items":[]}"#.to_vec(), || Ok(()))
        .unwrap();
    assert_eq!(report(&lab).unreadable, 2);
    let mut chat = example(CHAT);
    chat["turns"][1]["status"] = json!("running");
    lab.write(A, CHAT, &chat);
    assert_eq!(report(&lab).unfinished, 1);
    let dir = lab.account(A);
    symlink(
        dir.join(format!("{CHAT}.enc")),
        dir.join(format!("{}.enc", Uuid::new_v4())),
    )
    .unwrap();
    fs::write(dir.join("odd.enc"), "").unwrap();
    assert_eq!(report(&lab).unreadable, 4);
}
