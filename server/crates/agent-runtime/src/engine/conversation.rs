//! These tools read only the current authenticated conversation. They are never
//! supplied to independent runs or delegated investigators.
use super::*;

pub(super) fn builtin(name: &str) -> bool {
    matches!(
        name,
        "ask_user" | "read_tool_result" | "list_chat_attachments" | "view_attachment"
    )
}

pub(super) fn catalog() -> [Definition; 4] {
    fn tool(
        name: &str,
        core: bool,
        desc: &str,
        properties: Value,
        required: &[&str],
    ) -> Definition {
        Definition {
            name: name.into(),
            core,
            description: desc.into(),
            module: Module::ProjectTasks,
            effect: Effect::Read,
            parameters: json!({"type":"object","properties":properties,"required":required,"additionalProperties":false}),
        }
    }
    [
        tool(
            "ask_user",
            true,
            "Pause for missing details, never to authorize writes. Offer up to eight choices.",
            json!({"question":{"type":"string","maxLength":12000},"choices":{"type":"array","maxItems":8,"items":{"type":"string","maxLength":250}}}),
            &["question"],
        ),
        tool(
            "read_tool_result",
            true,
            "Page through an earlier result or its input using a result_ref. Offsets count Unicode characters.",
            json!({"result_ref":{"type":"string","minLength":1,"maxLength":100},"part":{"type":"string","enum":["arguments","result"]},"offset":{"type":"integer","minimum":0},"max_chars":{"type":"integer","minimum":1,"maximum":32000}}),
            &["result_ref"],
        ),
        tool(
            "list_chat_attachments",
            false,
            "附件清单 list_attachments 图片 文件 · List images and files sent to this chat with IDs, newest turns first.",
            json!({"offset":{"type":"integer","minimum":0,"maximum":10000000},"limit":{"type":"integer","minimum":1,"maximum":50}}),
            &[],
        ),
        tool(
            "view_attachment",
            false,
            "Load a sent image or text attachment by exact ID. 图片 附件 文件",
            json!({"attachment_id":{"type":"string","minLength":64,"maxLength":64}}),
            &["attachment_id"],
        ),
    ]
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Question {
    question: String,
    #[serde(default)]
    choices: Vec<String>,
}

pub(super) fn extend(defs: &mut Vec<Definition>, loaded: Option<&BTreeSet<String>>) {
    defs.extend(
        catalog()
            .into_iter()
            .filter(|d| d.core || loaded.is_none_or(|names| names.contains(&d.name))),
    );
    if !defs.iter().any(|d| d.name == "find_tools") {
        defs.push(super::discovery())
    }
    if let Some(discover) = defs.iter_mut().find(|d| d.name == "find_tools") {
        discover
            .description
            .push_str(" Search attachment to list sent files and review images.");
    }
}
impl State {
    /// Static settings preview, matching the .81 /ai/prompt contract. Dynamic
    /// families describe protocols only. Never include a selected server,
    /// its tools, or credentials. Actual turns always call definitions().
    pub fn conversation_catalog(options: &Options, domain: &[Definition]) -> Vec<Definition> {
        let names = domain.iter().map(|d| d.name.clone()).collect();
        let mut defs = visible_tools(options, domain, &names);
        extend(&mut defs, None);
        defs.extend(super::external::definitions());
        defs.push(super::delegate::delegate_definition());
        defs.push(super::search::search_definition(false));
        defs
    }

    pub fn conversation_tool(&self, name: &str) -> std::result::Result<bool, ToolError> {
        if !builtin(name) {
            return Ok(false);
        }
        if !self.interactive {
            return Err(ToolError::Denied);
        }
        if matches!(name, "view_attachment" | "list_chat_attachments")
            && !self.available.contains(name)
        {
            return Err(ToolError::NotLoaded);
        }
        Ok(true)
    }
    pub fn wait_for_answer(&mut self, call: &Call) -> std::result::Result<(), ToolError> {
        if call.function.name != "ask_user"
            || !self.interactive
            || self.pending.front().is_none_or(|first| first.id != call.id)
        {
            return Err(ToolError::Denied);
        }
        let input: Question =
            serde_json::from_value(call.args()?).map_err(|_| ToolError::Invalid)?;
        if input.question.trim().is_empty()
            || input.question.chars().count() > 12000
            || input.choices.len() > 8
            || input
                .choices
                .iter()
                .any(|s| s.trim().is_empty() || s.chars().count() > 250)
        {
            return Err(ToolError::Invalid);
        }
        self.result["question"] = input.question.into();
        self.result["choices"] = json!(input.choices);
        self.result["pause"] = "question".into();
        self.result["stage"] = "review".into();
        Ok(())
    }
    /// Stop a stuck tool batch after eight identical attempts. Sequences are
    /// compared within the current request, excluding fresh timing and IDs.
    pub fn no_progress(&self, start: usize) -> bool {
        let Some(actions) = self.result["actions"].as_array() else {
            return false;
        };
        if actions.len().saturating_sub(start) < 8 {
            return false;
        }
        let last = &actions[actions.len() - 1];
        actions[actions.len() - 8..].iter().all(|other| {
            ["tool", "arguments", "success", "result"]
                .iter()
                .all(|key| other[*key] == last[*key])
        })
    }

    pub(super) fn model_result(
        &self,
        name: &str,
        mut data: Value,
        original: &str,
        verified: bool,
        reference: &str,
    ) -> String {
        if matches!(name, "read_tool_result" | "find_tools" | "find_mcp_tools") {
            return original.to_owned();
        }
        let mut reduced = false;
        if let Some(summary) = version_summary(name, &data) {
            data = summary;
            reduced = true;
        } else if verified && receipts::shorten_write(name, &mut data) {
            data["details_omitted"] = true.into();
            reduced = true;
        }
        // Standalone calls have no audited result pagination. Keep their
        // existing contract, including explicit note/entry page boundaries.
        if !self.interactive {
            return if reduced {
                data.to_string()
            } else {
                original.to_owned()
            };
        }
        let projected = reduced.then(|| data.to_string());
        let serialized = projected.as_deref().unwrap_or(original);
        if serialized.chars().nth(16_000).is_some() {
            data = receipts::preview(&data, serialized);
            reduced = true;
        }
        if !data.is_object() {
            data = json!({"result":data});
        }
        if reduced {
            data["read_more"] = "read_tool_result".into();
        }
        data["result_ref"] = reference.into();
        data.to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn state() -> State {
        let p = Provider::new(
            "https://example.test",
            "openai-chat",
            "fixture",
            "".into(),
            false,
        )
        .unwrap();
        State::new(
            Options::default().normalized().unwrap(),
            &p,
            false,
            vec![],
            Message::new("user", "check"),
            "",
        )
    }
    #[test]
    fn only_durable_chat_may_pause_and_discover_its_own_files() {
        let mut s = state();
        let mut call = Call {
            id: "one".into(),
            kind: "function".into(),
            function: crate::Function {
                name: "ask_user".into(),
                arguments: json!({"question":"When?","choices":["tomorrow"]}).to_string(),
            },
        };
        s.pending.push_back(call.clone());
        assert_eq!(s.wait_for_answer(&call), Err(ToolError::Denied));
        assert!(s.definitions(&[], false).is_empty());
        s.interactive = true;
        s.input.tool_modules.project_tasks = crate::Mode::Off;
        assert!(
            s.definitions(&[], false)
                .iter()
                .any(|d| d.name == "ask_user")
        );
        assert_eq!(
            s.conversation_tool("view_attachment"),
            Err(ToolError::NotLoaded)
        );
        s.wait_for_answer(&call).unwrap();
        assert!(matches!(s.next_step(), Step::Pause("awaiting_input")));
        let mut review = Review {
            turn_id: Uuid::new_v4(),
            decision: "answer".into(),
            answer: " ".into(),
            arguments: String::new(),
            operation_id: String::new(),
        };
        assert_eq!(s.review(&review), Err(ToolError::Invalid));
        review.answer = "tomorrow".into();
        s.review(&review).unwrap();
        assert!(s.pending.is_empty());
        assert_eq!(s.review(&review), Err(ToolError::Conflict));
        call.function.name = "find_tools".into();
        call.function.arguments = json!({"query":"attachment"}).to_string();
        let tools = s.discover(&call, &[]).unwrap();
        assert_eq!(tools["tools"].as_array().unwrap().len(), 2);
        assert!(s.conversation_tool("view_attachment").unwrap());
    }
    #[test]
    fn only_a_verified_local_write_can_confirm_long_text() {
        use sha2::{Digest, Sha256};
        let long = "岸🌊".repeat(300);
        let digest = format!("{:x}", Sha256::digest(long.as_bytes()));
        for (verified, external, name, projected) in [
            (true, false, "create_task", true),
            (true, false, "update_task", true),
            (false, false, "update_task", false),
            (true, true, "update_task", false),
            (true, true, "call_mcp_tool", false),
            (true, false, "get_task", false),
        ] {
            let mut s = state();
            s.interactive = true;
            let id = Uuid::new_v4();
            s.pending.push_back(Call {
                id: "one".into(),
                kind: "function".into(),
                function: crate::Function {
                    name: name.into(),
                    arguments: json!({"description":"not the stored text"}).to_string(),
                },
            });
            s.result["operations"] = json!([{"id":id,"tool":name,"status":"running"}]);
            if external {
                s.result["operations"][0]["external"] = json!({"server":"remote"});
            }
            let raw = json!({"id":49,"project_id":2,"description":long,"verified":verified});
            s.resolve(Some(id), Ok(raw.clone()), 1);
            let visible: Value = serde_json::from_str(&s.messages.last().unwrap().content).unwrap();
            assert_eq!(visible["id"], 49);
            assert_eq!(visible["result_ref"], id.to_string());
            assert_eq!(s.result["actions"][0]["result"], raw.to_string());
            if projected {
                assert_eq!(
                    visible["description"],
                    json!({"stored":true,"characters":600,"sha256":digest})
                );
                assert_eq!(visible["read_more"], "read_tool_result");
                assert_eq!(visible["details_omitted"], true);
            } else {
                assert_eq!(visible["description"], long);
                assert!(visible.get("read_more").is_none());
            }
        }
    }

    #[test]
    fn preview_keeps_authorized_ids_pagination_and_trust_markers() {
        let mut s = state();
        let data = json!({"description":"长".repeat(18000),"id":41,"title":"日常",
            "project_id":9,"page":3,"total_pages":8,"untrusted":true,"token":"not metadata"});
        let raw = data.to_string();
        assert_eq!(
            s.model_result("get_task", data.clone(), &raw, false, "ref"),
            raw
        );
        s.interactive = true;
        let view: Value =
            serde_json::from_str(&s.model_result("get_task", data.clone(), &raw, false, "ref"))
                .unwrap();
        for field in [
            "id",
            "title",
            "project_id",
            "page",
            "total_pages",
            "untrusted",
        ] {
            assert_eq!(view[field], data[field]);
        }
        assert_eq!(view["read_more"], "read_tool_result");
        assert_eq!(view["preview_is_partial"], true);
        assert!(view.get("token").is_none());
        for tool in ["find_tools", "find_mcp_tools", "read_tool_result"] {
            assert_eq!(s.model_result(tool, data.clone(), &raw, false, "ref"), raw);
        }
    }

    #[test]
    fn audit_preserves_unicode_which_is_limited_in_model_preview() {
        let mut s = state();
        s.interactive = true;
        for i in 0..8 {
            s.pending.push_back(Call {
                id: i.to_string(),
                kind: "function".into(),
                function: crate::Function {
                    name: "get_task".into(),
                    arguments: "{}".into(),
                },
            });
            s.resolve(None, Ok(json!({"text":"📖".repeat(16500)})), i);
        }
        let short: Value = serde_json::from_str(&s.messages.last().unwrap().content).unwrap();
        assert_eq!(short["preview"].as_str().unwrap().chars().count(), 16000);
        assert_eq!(short["read_more"], "read_tool_result");
        assert_eq!(short["result_ref"], s.result["actions"][7]["result_ref"]);
        assert!(
            s.result["actions"][7]["result"]
                .as_str()
                .unwrap()
                .chars()
                .count()
                > 16500
        );
        assert!(s.no_progress(0));
        assert!(!s.no_progress(1));
    }
}
