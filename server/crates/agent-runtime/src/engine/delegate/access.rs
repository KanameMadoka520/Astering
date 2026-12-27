//! A turn-scoped selection admitted by the host. This must remain separate
//! from the model-supplied delegate_tasks arguments and reusable profiles.
use super::*;

#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(default, deny_unknown_fields)]
pub struct ChildAccess {
    pub mcp_server_ids: Vec<String>,
    pub image_ids: Vec<String>,
}

impl ChildAccess {
    pub(in crate::engine) fn definition(&self) -> Definition {
        let mut tool = delegate_definition();
        tool.description.push_str(&format!(
            " Only user-selected extras reach each child. Images: {}. Read-only MCP servers: {}. Do not copy private data into the goal to bypass these limits.",
            self.image_ids.len(),self.mcp_server_ids.len()
        ));
        tool
    }

    pub fn empty(&self) -> bool {
        self.mcp_server_ids.is_empty() && self.image_ids.is_empty()
    }
    pub fn permitted(&self, parent: &Options, images: &[String]) -> bool {
        self.valid(parent) && subset(&self.image_ids, images)
    }
    pub(super) fn valid(&self, parent: &Options) -> bool {
        parent.enable_subagents
            && self.mcp_server_ids.len() <= 20
            && subset(&self.mcp_server_ids, &parent.mcp_server_ids)
            && self.image_ids.len() <= 16
            && self.image_ids.iter().all(|id| {
                id.len() == 64
                    && id
                        .bytes()
                        .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
            })
            && self.image_ids.iter().collect::<BTreeSet<_>>().len() == self.image_ids.len()
    }
}

fn subset(ids: &[String], allowed: &[String]) -> bool {
    ids.iter()
        .enumerate()
        .all(|(i, id)| !ids[..i].contains(id) && allowed.contains(id))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn delegated_ids_must_be_explicit_and_already_selected() {
        let mut parent = Options {
            enable_subagents: true,
            mcp_server_ids: vec!["checked".into()],
            ..Default::default()
        };
        let images = vec!["a".repeat(64), "b".repeat(64)];
        let mut grant = ChildAccess {
            image_ids: vec![images[1].clone()],
            mcp_server_ids: vec!["checked".into()],
        };
        assert!(grant.permitted(&parent, &images));
        let hint = grant.definition().description;
        assert!(hint.contains("Images: 1. Read-only MCP servers: 1."));
        assert!(!hint.contains("checked") && !hint.contains(&images[1]));
        assert!(
            ChildAccess::default()
                .definition()
                .description
                .contains("Images: 0. Read-only MCP servers: 0.")
        );
        assert!(!grant.permitted(&parent, &images[..1]));
        grant.mcp_server_ids.push("checked".into());
        assert!(!grant.permitted(&parent, &images));
        grant.mcp_server_ids = vec!["unselected".into()];
        assert!(!grant.permitted(&parent, &images));
        grant.mcp_server_ids.clear();
        parent.enable_subagents = false;
        assert!(!grant.permitted(&parent, &images));
        assert!(serde_json::from_value::<ChildAccess>(json!({"allow_write":true})).is_err());
    }
}
