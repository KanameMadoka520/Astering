//! Per-project opaque representation validator. A title edit does not
//! invalidate a background selection. Never expose a private Drive file ID.
use super::*;
use axum::http::{
    HeaderValue,
    header::{ACCESS_CONTROL_EXPOSE_HEADERS, IF_MATCH},
};
use hmac::{Hmac, Mac};
use sha2::Sha256;

const KEY: &str = "x-astering-background-etag";
const STALE: Problem = Problem::Request(
    StatusCode::PRECONDITION_FAILED,
    0,
    "project_background_changed",
);

pub(super) struct Revision(Hmac<Sha256>);
impl Revision {
    pub(super) fn new(secret: &str) -> std::result::Result<Self, &'static str> {
        let mut mac = Hmac::<Sha256>::new_from_slice(secret.as_bytes())
            .map_err(|_| "Invalid background revision secret")?;
        mac.update(b"Astering/background/v1\0");
        Ok(Self(mac))
    }
    fn tag(&self, project: i64, file: i64, blur: &str) -> String {
        let mut mac = self.0.clone();
        mac.update(&project.to_be_bytes());
        mac.update(&file.to_be_bytes());
        mac.update(blur.as_bytes());
        format!("\"{:x}\"", mac.finalize().into_bytes())
    }
}

impl Store {
    pub(crate) fn background_tag(&self, project: i64, file: i64, blur: &str) -> String {
        self.background_revision.tag(project, file, blur)
    }
    pub(crate) fn expose_background_tag(&self, headers: &mut HeaderMap, tag: String) -> Result<()> {
        headers.insert(
            KEY,
            HeaderValue::try_from(tag).map_err(|_| Problem::invalid())?,
        );
        headers.append(ACCESS_CONTROL_EXPOSE_HEADERS, HeaderValue::from_static(KEY));
        Ok(())
    }

    /// Call only after acquiring the project write gate and checking permissions.
    /// Old .81 clients have no validator. An explicit stale or ambiguous value
    /// must never silently become an unconditional write.
    pub(super) async fn check_background(
        &self,
        db: &mut PgConnection,
        project: ProjectId,
        headers: &HeaderMap,
    ) -> Result<()> {
        let Some(expected) = headers.get(IF_MATCH) else {
            return Ok(());
        };
        let (file,blur):(i64,String)=sqlx::query_as(
          "SELECT COALESCE(background_file_id,0),COALESCE(background_blur_hash,'') FROM projects WHERE id=$1 FOR UPDATE")
          .bind(project).fetch_one(db).await?;
        if expected.as_bytes() != self.background_tag(project.0, file, &blur).as_bytes()
            || headers.get_all(IF_MATCH).iter().count() != 1
        {
            return Err(STALE);
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn separate_projects_files_blur_and_instances() {
        let a = Revision::new("one").unwrap();
        let original = a.tag(123, 456, "");
        assert_eq!(original.len(), 66);
        assert_eq!(a.tag(123, 456, ""), original);
        assert_ne!(a.tag(123, 456, "changed"), original);
        assert_ne!(a.tag(123, 0, ""), original);
        assert_ne!(a.tag(12, 3456, ""), original);
        assert_ne!(Revision::new("two").unwrap().tag(123, 456, ""), original);
    }
}
