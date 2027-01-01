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

#[tokio::test]
async fn legacy_blobs_are_deduplicated_by_owner_and_classified_by_live_references() {
    let lab = Lab::new();
    assert_eq!(lab.1.legacy_chat_count(A).await.unwrap(), 0);
    assert!(lab.1.legacy_chat_files(A).await.unwrap().files.is_empty());
    let shared = storage::fingerprint(b"shared attachment");
    let retained = storage::fingerprint(b"retained attachment");
    let duplicate = storage::fingerprint(b"drive attachment");
    let missing = storage::fingerprint(b"missing attachment");
    let mismatch = storage::fingerprint(b"unexpected digest");
    let attachment = |id: &str, size: usize| json!({"id":id,"name":"private-filename.txt","mime":"text/plain","size":size});
    let mut chat = example(CHAT);
    chat["draft_attachments"] = json!([attachment(&shared, 17), attachment(&mismatch, 17)]);
    chat["turns"][0]["attachments"] = json!([attachment(&shared, 17), attachment(&missing, 18)]);
    let mut drive = attachment(&duplicate, 16);
    drive["drive_file_id"] = json!(12345);
    chat["contexts"][0][0]["attachments"] = json!([attachment(&retained, 19), drive]);
    lab.write(A, CHAT, &chat);
    let second = Uuid::from_u128(92);
    let mut chat = example(second);
    chat["draft_attachments"] = json!([attachment(&shared, 17)]);
    lab.write(A, second, &chat);
    chat["draft_attachments"][0]["drive_file_id"] = json!(-1);
    lab.write(B, second, &chat);

    for owner in [A, B] {
        fs::create_dir_all(lab.account(owner).join("attachments")).unwrap();
        lab.files(owner)
            .put_legacy_fixture(&shared, b"shared attachment")
            .unwrap();
    }
    let files = lab.files(A);
    files
        .put_legacy_fixture(&retained, b"retained attachment")
        .unwrap();
    files
        .put_legacy_fixture(&duplicate, b"drive attachment")
        .unwrap();
    files
        .put_legacy_fixture(&mismatch, b"bytes under a different digest")
        .unwrap();

    let audit = inspect_archive(lab.0.path(), SECRET, &[A.0, B.0]).unwrap();
    assert_eq!(audit.legacy_images, 5);
    assert_eq!(audit.referenced_legacy_images, 3);
    assert_eq!(audit.visible_legacy_images, 2);
    assert_eq!(audit.unreferenced_legacy_images, 1);
    assert_eq!(audit.missing_images, 1);
    assert_eq!(audit.unreadable, 0);
    assert!(!audit.clean());
    let summary = serde_json::to_string(&audit).unwrap();
    for private in [shared.as_str(), "private-filename.txt", "12345", SECRET] {
        assert!(!summary.contains(private));
    }

    assert_eq!(lab.1.legacy_chat_count(A).await.unwrap(), 4);
    let own = lab.1.legacy_chat_files(A).await.unwrap();
    assert_eq!(own.files.len(), 1);
    assert_eq!(own.files[0].id, shared);
    assert_eq!(own.unavailable, 3);
    let peer = lab.1.legacy_chat_files(B).await.unwrap();
    assert_eq!(peer.files.len(), 1);
    assert_eq!(peer.unavailable, 0);
    assert_eq!(peer.files[0].conversation_id, second);
    assert_eq!(peer.files[0].id, shared);
    fs::write(lab.account(A).join(format!("{second}.enc")), b"unreadable").unwrap();
    let audit = inspect_archive(lab.0.path(), SECRET, &[A.0, B.0]).unwrap();
    assert_eq!(audit.legacy_images, 5);
    assert_eq!(audit.referenced_legacy_images, 3);
    assert_eq!(audit.unreferenced_legacy_images, 0);
    assert_eq!(audit.unreadable, 1);
}
