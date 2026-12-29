use super::*;
use std::io::Write;
use tempfile::tempdir;

#[test]
fn configured_root_anchors_local_paths_but_not_object_keys() {
    let dir = tempdir().unwrap();
    let file = dir.path().join("settings.yaml");
    std::fs::write(
        &file,
        "service: {rootpath: data}\nfiles: {basepath: media}\n",
    )
    .unwrap();
    let settings = load(Some(&file), false).unwrap();
    for (name, value) in [
        ("SERVICE_ROOTPATH", "data"),
        ("FILES_BASEPATH", "data/media"),
        ("LOG_PATH", "data/logs"),
    ] {
        assert_eq!(Path::new(settings[name].as_str()), dir.path().join(value));
    }
    assert_eq!(settings["S3_RAW_PREFIX"].as_str(), "media");
}

#[test]
fn explicit_paths_and_keys_are_unambiguous() {
    for values in [
        vec!["--config", "one.yaml", "migrate", "status"],
        vec!["migrate", "--config=one.yaml", "status"],
        vec!["migrate", "status", "--config", "one.yaml"],
    ] {
        let mut args = values.into_iter().map(String::from).collect();
        assert_eq!(remove_config(&mut args).unwrap(), Some("one.yaml".into()));
        assert_eq!(args, ["migrate", "status"]);
    }
    for values in [
        vec!["--config", "--config"],
        vec!["--config="],
        vec!["--config=a", "--config=b"],
    ] {
        assert!(remove_config(&mut values.into_iter().map(String::from).collect()).is_err());
    }
    let names = KEYS.lines().map(variable).collect::<BTreeSet<_>>();
    assert_eq!(names.len(), KEYS.lines().count());
    assert!(!names.contains("SERVICE_TESTINGTOKEN"));
    assert!(!names.contains("JOBS_MAIL"));
    assert!(!names.contains("SUPERADMIN_IDS"));
}

#[test]
fn duplicate_mappings_budgets_and_includes_fail_closed() {
    for sample in [
        "service: {timezone: UTC, timezone: GMT}",
        "service: {timezone: UTC, TIMEZONE: GMT}",
        "service.timezone: GMT\nservice:\n  timezone: UTC",
        "database.password.file: a\ndatabase: {password: b}",
        "auth: {ldap: {ca_pem: 100}}",
        "files: {s3: {accesskey: 100}}",
        "files: {s3: {secretkey: 100}}",
        "files: {s3: {accesskey: {file: 100}}}",
        "files: {s3: {secretkey: {file: 100}}}",
        "files.s3.accesskey.file: 100",
        "files.s3.secretkey.file: 100",
        "service: {testingtoken: turn_on}",
        "database: {password: 23111}",
        "database: {sslkey: 123}",
        "database: {sslcert: true}",
        "database: {sslrootcert: 456}",
        "mailer: {password: false}",
        "service: {secret: null}",
        "service: {secret: {file: credential, nested: disallowed}}",
        "service: {rootpath: {file: missing}}",
        "service: {maxitemsperpage: .inf}",
        "auth: &set {local: {enabled: true}}",
        "service: {secret: !include data}",
        "service: {motd: hello}\n---\nservice: {motd: world}",
        "service: {<<: {motd: hello}}",
        "service:\n  motd: [[[[[[[[[[[[[[[[[[[[[[]]]]]]]]]]]]]]]]]]]]]]",
        "service: {secret: unsafe_yml_secret\n  bad[]",
    ] {
        let result = yaml::decode(sample);
        assert!(result.is_err(), "Invalid YAML was accepted: {sample}");
        assert!(!result.unwrap_err().contains("unsafe_yml_secret"));
    }
}

#[test]
fn regular_files_only_and_relative_secret_resolution() {
    let dir = tempdir().unwrap();
    let root = dir.path();
    std::fs::write(root.join("key"), "source-credential\r\n").unwrap();
    assert_eq!(indirect(root, "key").unwrap(), "source-credential");
    let file = root.join("config.yaml");
    std::fs::write(&file, "redis:\n  db: 3\nkeyvalue:\n  type: redis\n").unwrap();
    assert!(load(Some(&file), false).is_err());
    assert!(load(Some(&file), true).is_ok());
    std::os::unix::fs::symlink(root.join("key"), root.join("link")).unwrap();
    assert!(indirect(root, "link").is_err());
    assert!(indirect(root, "missing").is_err());
    assert!(indirect(root, ".").is_err());
    assert!(indirect(root, "${UNKNOWN_VALIDATION_DIRECTORY}/key").is_err());
    let mut huge = File::create(root.join("big")).unwrap();
    huge.write_all(&vec![1; VALUE_LIMIT + 1]).unwrap();
    assert!(indirect(root, "big").is_err());
}

#[test]
fn key_paths_preserve_underscores_and_provider_fields() {
    let data=yaml::decode("defaultsettings:\n  overdue_tasks_reminders_time: '10:15'\nauth:\n  openid:\n    providers:\n      campus_login:\n        name: Example\n        clientid: '0142'\n        forceuserinfo: 'true'\n").unwrap();
    assert_eq!(
        data["defaultsettings.overdue_tasks_reminders_time"],
        "10:15"
    );
    let json = providers::render(Path::new("."), Some(data["auth.openid.providers"].clone()))
        .unwrap()
        .unwrap();
    let providers: Value = serde_json::from_str(&json).unwrap();
    assert_eq!(providers["campus_login"]["clientid"], "0142");
    assert_eq!(providers["campus_login"]["forceuserinfo"], true);
}

#[test]
fn inactive_redis_template_is_not_an_opt_in() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("config.yml");
    for (flag, valid) in [
        ("", true),
        ("enabled: false,", true),
        ("enabled: 0,", true),
        ("enabled: true,", false),
        ("enabled: 1,", false),
        ("enabled: typo,", false),
    ] {
        let body = format!(
            "ratelimit: {{store: keyvalue}}\nkeyvalue: {{type: memory}}\nredis: {{{flag} host: 'localhost:6379', db: 0, password: ''}}\n"
        );
        std::fs::write(&path, body).unwrap();
        assert_eq!(load(Some(&path), false).is_ok(), valid, "{flag}");
    }
}

#[test]
fn s3_identifiers_are_text_even_when_numeric() {
    let dir = tempdir().unwrap();
    let config = dir.path().join("test.yml");
    std::fs::write(dir.path().join("key"), "0001200\n").unwrap();
    std::fs::write(
        &config,
        "files: {s3: {accesskey: '0001', secretkey: {file: key}}}",
    )
    .unwrap();
    let map = load(Some(&config), false).unwrap();
    assert_eq!(map["FILES_S3_ACCESSKEY"].as_str(), "0001");
    assert_eq!(map["FILES_S3_SECRETKEY"].as_str(), "0001200");
}
