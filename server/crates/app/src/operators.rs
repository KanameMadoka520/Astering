//! Site administrators cannot reset or remove deployment operators. Use
//! exactly the deployment allowlists that guard those capabilities. Existing
//! installations can set an empty settings list to disable the legacy key.
use std::{collections::BTreeSet, env, ffi::OsString};

fn ids(value: Option<OsString>) -> BTreeSet<i64> {
    value
        .unwrap_or_default()
        .to_string_lossy()
        .split(',')
        .filter_map(|s| s.trim().parse::<i64>().ok())
        .filter(|id| *id > 0)
        .collect()
}

pub(crate) fn usage() -> BTreeSet<i64> {
    ids(env::var_os("ASTERING_USAGE_ADMIN_IDS"))
}
fn settings() -> BTreeSet<i64> {
    ids(env::var_os("ASTERING_SETTINGS_ADMIN_IDS")
        .or_else(|| env::var_os("TCYMC_SETTINGS_ADMIN_IDS")))
}
fn accounts() -> BTreeSet<i64> {
    ids(env::var_os("ASTERING_SUPERADMIN_IDS"))
}

pub(crate) fn can_configure(uid: i64) -> bool {
    settings().contains(&uid)
}
pub(crate) fn superadmin(uid: i64) -> bool {
    accounts().contains(&uid)
}
pub(crate) fn protected() -> BTreeSet<i64> {
    let mut list = accounts();
    list.extend(usage());
    list.extend(settings());
    list
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_explicit_positive_ids() {
        assert!(ids(None).is_empty());
        assert_eq!(
            ids(Some(" 30, 0, 4,-6, 4, ,na,3.0 ".into())),
            BTreeSet::from([4, 30])
        );
    }
}
