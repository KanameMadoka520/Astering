//! Stable provider-facing schemas, with domain contracts appended to the
//! conversation by discovery. Parsing an envelope never grants authority.
//! Every underlying call still goes through locate, plan and actor checks.
use super::*;

const WRAPPER: &str = "invoke_tool";
fn dynamic(name: &str) -> bool {
    matches!(
        name,
        "find_mcp_tools" | "call_mcp_tool" | "delegate_tasks" | "web_search"
    )
}
pub(super) fn domain_tool(name: &str) -> bool {
    !dynamic(name) && !matches!(name, WRAPPER | "find_tools") && !conversation::builtin(name)
}
pub(super) fn advertise(defs: &mut Vec<Definition>) {
    if !defs.iter().any(|d| d.name == "find_tools") {
        return;
    }
    defs.push(Definition{
   module:Module::ProjectTasks,effect:Effect::Read,name:WRAPPER.into(),core:true,
   description:"Call one application tool returned by find_tools. Use its exact name and argument object. Current permissions, validation and review still apply.".into(),
   parameters:json!({"type":"object","properties":{
    "name":{"type":"string","maxLength":128,"minLength":1},
    "arguments":{"type":"object","additionalProperties":true}
   },"required":["name","arguments"],"additionalProperties":false}),
 })
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Invoke {
    name: String,
    arguments: serde_json::Map<String, Value>,
}
/// Preserve the original wire name, ID, arguments and any provider-native
/// message on the transcript. Only the execution queue gets the inner call.
/// An invalid envelope stays wrapped and is rejected by locate().
pub(super) fn unpack(call: &Call, visible: &[Definition]) -> Call {
    let mut result = call.clone();
    if call.function.name != WRAPPER || call.function.arguments.len() > 256 * 1024 {
        return result;
    }
    let Ok(body) = serde_json::from_str::<Invoke>(&call.function.arguments) else {
        return result;
    };
    if body.name.is_empty()
        || body.name.len() > 128
        || matches!(body.name.as_str(), WRAPPER | "find_tools")
        // A dynamic family is not part of the domain catalogue. Unwrap it
        // only if this very model request included both the transport and
        // the opted-in function. The worker re-authorizes it at execution.
        || (dynamic(&body.name) && !(visible.iter().any(|d| d.name == WRAPPER)
            && visible.iter().any(|d| d.name == body.name)))
        || !body
            .name
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'_')
    {
        return result;
    }
    result.function.name = body.name;
    result.function.arguments = Value::Object(body.arguments).to_string();
    result
}
pub(super) fn revised(original: &Call, direct: &Call, fields: Value) -> String {
    if original.function.name == WRAPPER {
        json!({"name":direct.function.name,"arguments":fields}).to_string()
    } else {
        direct.function.arguments.clone()
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Search {
    query: String,
    limit: Option<usize>,
}

// Keep word-prefix queries (assign → assignees) but do not match inside
// an opposite verb (move → remove, assign → unassign). A Han query can
// occur anywhere. Parameter names are not a searchable document.
fn contains_term(text: &str, term: &str) -> bool {
    if term.is_empty() {
        return false;
    }
    if !term.as_bytes()[0].is_ascii_lowercase() {
        return text.contains(term);
    }
    text.match_indices(term)
        .any(|(i, _)| i == 0 || !text.as_bytes()[i - 1].is_ascii_lowercase())
}

impl State {
    pub fn discover(
        &mut self,
        call: &Call,
        catalog: &[Definition],
    ) -> std::result::Result<Value, ToolError> {
        self.discover_enabled(call, catalog, false)
    }

    pub fn discover_enabled(
        &mut self,
        call: &Call,
        catalog: &[Definition],
        search_configured: bool,
    ) -> std::result::Result<Value, ToolError> {
        if self.needs_search() {
            return Err(ToolError::Denied);
        }
        if call.function.name != "find_tools" || call.function.arguments.len() > 160 * 1024 {
            return Err(ToolError::Invalid);
        }
        let Search { query, limit } = serde_json::from_str::<Search>(&call.function.arguments)
            .map_err(|_| ToolError::Invalid)?;
        let limit = limit.unwrap_or(5);
        if query.chars().count() > 12000 || !(1..=5).contains(&limit) {
            return Err(ToolError::Invalid);
        }
        let q = query.to_lowercase();
        let terms: Vec<_> = q
            .split(|c: char| c.is_whitespace() || matches!(c, ',' | '，' | '/'))
            .filter(|term| !term.is_empty())
            // Bound substring scans for pathological whitespace-separated
            // queries. Long prompts stay legal but cannot multiply the work
            // of every catalogue entry by thousands of individual terms.
            .take(128)
            .collect();
        if terms.is_empty() {
            return Err(ToolError::Invalid);
        }
        let own = conversation::catalog();
        let enabled = self.definitions(&[], search_configured);
        let mut matches: Vec<_> = catalog
            .iter()
            .filter(|d| domain_tool(&d.name) && self.input.allows(d))
            .chain(own.iter().filter(|_| self.interactive))
            .chain(enabled.iter().filter(|d| dynamic(&d.name)))
            .filter_map(|d| {
                let text = d.description.to_lowercase();
                let (topic, prose) = text.split_once('·').unwrap_or(("", &text));
                let score: usize = terms
                    .iter()
                    .map(|term| {
                        if d.name == *term {
                            1000
                        } else if contains_term(&d.name, term) {
                            20
                        } else if contains_term(topic, term) {
                            5
                        } else {
                            usize::from(contains_term(prose, term))
                        }
                    })
                    .sum();
                (score > 0).then_some((score, d))
            })
            .collect();
        if terms.len() == 1 && matches.iter().any(|(score, _)| *score == 1000) {
            matches.retain(|(score, _)| *score == 1000)
        }
        matches.sort_by_key(|(score, _)| std::cmp::Reverse(*score));
        let total = matches.len();
        if total == 0 {
            return Ok(json!({"tools":[]}));
        }
        let mut contracts = Vec::with_capacity(total.min(limit));
        for (_, d) in matches.into_iter().take(limit) {
            // The catalogue is a bounded set supplied by the server, not the
            // model. Store names only, never grow the provider's tools prefix.
            self.available.insert(d.name.clone());
            contracts.push(d.schema());
        }
        Ok(
            json!({"transport":"invoke_tool_v1","tools":contracts,"matched":total,"more_available":total>limit,
       "note":"Use invoke_tool with name and arguments matching a returned contract. Reuse while in context. No matches do not establish an account permission denial."}),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn setup() -> (Provider, State, Vec<Definition>) {
        let p = Provider::new(
            "https://example.test",
            "openai-chat",
            "fixture",
            "".into(),
            false,
        )
        .unwrap();
        let q = serde_json::from_value::<Options>(json!({"mode":"write","approval":"review"}))
            .unwrap()
            .normalized()
            .unwrap();
        let mut s = State::new(q, &p, false, vec![], Message::new("user", "task"), "");
        s.interactive = true;
        let catalog = (0..60)
            .map(|i| Definition {
                module: Module::ProjectTasks,
                effect: Effect::Write,
                core: false,
                name: format!("update_{i}"),
                description: "批量归档".into(),
                parameters: json!({"type":"object","properties":{"id":{"type":"integer"}}}),
            })
            .collect();
        (p, s, catalog)
    }
    fn call(name: &str, args: Value) -> Call {
        Call {
            id: "a".into(),
            kind: "function".into(),
            function: crate::Function {
                name: name.into(),
                arguments: args.to_string(),
            },
        }
    }
    fn load(name: &str) -> Call {
        call("find_tools", json!({"query":name}))
    }
    #[test]
    fn search_prefixes_are_not_opposite_verbs() {
        for (text, term) in [
            ("move_task_to_bucket", "move"),
            ("list_task_assignees", "assign"),
            ("remove or move", "move"),
            ("任务移动到列", "移动"),
        ] {
            assert!(contains_term(text, term));
        }
        for (text, term) in [
            ("remove_project_share", "move"),
            ("revoke or remove", "move"),
            ("unassign_task", "assign"),
            ("aaa_task", "a_task"),
        ] {
            assert!(!contains_term(text, term));
        }
    }
    #[test]
    fn stable_prefix_past_32_tools_with_fresh_authorization() {
        let (_, mut s, defs) = setup();
        let prefix = s.definitions(&defs, false);
        assert_eq!(prefix.iter().filter(|d| d.name == WRAPPER).count(), 1);
        let query = call("find_tools", json!({"query":"批量，归档","limit":2}));
        let group = s.discover(&query, &defs).unwrap();
        assert_eq!(group["matched"], 60);
        assert_eq!(group["more_available"], true);
        assert_eq!(group["tools"].as_array().unwrap().len(), 2);
        assert!(
            s.discover(
                &call("find_tools", json!({"query":"批量","limit":2,"write":true})),
                &defs
            )
            .is_err()
        );
        let last = call("update_59", json!({"id":4}));
        assert!(matches!(s.locate(&last, &defs), Err(ToolError::NotLoaded)));
        for d in &defs {
            let r = s.discover(&load(&d.name), &defs).unwrap();
            assert_eq!(r["transport"], "invoke_tool_v1");
            assert_eq!(r["tools"], json!([d.schema()]));
        }
        assert_eq!(s.available.len(), defs.len());
        assert_eq!(json!(prefix), json!(s.definitions(&defs, false)));
        assert!(s.locate(&last, &defs).is_ok());
        s.input.mode = crate::Mode::Read;
        assert!(matches!(s.locate(&last, &defs), Err(ToolError::Denied)));
        assert_eq!(
            s.discover(&load("update_59"), &defs).unwrap(),
            json!({"tools":[]})
        );
    }
    #[test]
    fn original_wire_call_is_preserved_and_local_approval_is_rebuilt() {
        let (p, mut s, defs) = setup();
        s.discover(&load("update_5"), &defs).unwrap();
        let wire = call(WRAPPER, json!({"name":"update_5","arguments":{"id":4}}));
        let mut message = Message::new("assistant", "");
        message.tool_calls.push(wire.clone());
        s.accept(
            Answer {
                message,
                ..Default::default()
            },
            &p,
            &s.definitions(&defs, false),
            String::new(),
            0,
            0,
        );
        let Step::Tool(task) = s.next_step() else {
            panic!()
        };
        assert_eq!(task.id, wire.id);
        assert_eq!(task.function.name, "update_5");
        assert_eq!(
            s.messages.last().unwrap().tool_calls[0].function.name,
            WRAPPER
        );
        let def = s.locate(&task, &defs).unwrap();
        let plan = Plan {
            units: 1,
            version: "current".into(),
            project_ids: vec![2],
            after: task.args().unwrap(),
            ..Default::default()
        };
        assert!(s.prepare(&def, &task, plan).unwrap().is_none());
        let pending = &s.result["pending"];
        assert_eq!(pending["tool"], "update_5");
        let edit = Review {
            turn_id: Uuid::new_v4(),
            operation_id: pending["id"].as_str().unwrap().to_string(),
            decision: "edit".into(),
            arguments: json!({"id":7}).to_string(),
            answer: String::new(),
        };
        s.review(&edit).unwrap();
        let edited = &s.messages.last().unwrap().tool_calls[0];
        assert_eq!(edited.function.name, WRAPPER);
        assert_eq!(
            edited.args().unwrap(),
            json!({"name":"update_5","arguments":{"id":7}})
        );
        assert_eq!(s.pending[0].args().unwrap(), json!({"id":7}));
        assert!(s.result["operations"].as_array().unwrap().is_empty());
    }
    #[test]
    fn preview_is_not_authority_and_dynamic_discovery_tracks_the_current_request() {
        let (_, mut s, defs) = setup();
        let query = |name| call(WRAPPER, json!({"name":name,"arguments":{"k":2}}));
        let preview = State::conversation_catalog(&s.input, &defs);
        assert!(preview.iter().all(|d| d.name != WRAPPER));
        let names = [
            "find_mcp_tools",
            "call_mcp_tool",
            "delegate_tasks",
            "web_search",
        ];
        for name in names {
            assert!(preview.iter().any(|d| d.name == name));
            assert_eq!(unpack(&query(name), &preview).function.name, WRAPPER);
            let contracts = s.discover(&load(name), &defs).unwrap();
            assert_eq!(contracts["tools"], json!([]));
        }
        s.input.enable_subagents = true;
        s.input.mcp_server_ids.push("private-server".into());
        let visible = s.definitions(&defs, true);
        for name in names {
            let contracts = s.discover_enabled(&load(name), &defs, true).unwrap();
            assert_eq!(contracts["tools"][0]["name"], name);
            assert!(!contracts.to_string().contains("private-server"));
            let inner = unpack(&query(name), &visible);
            assert_eq!(inner.function.name, name);
            assert_eq!(inner.args().unwrap(), json!({"k":2}));
        }
        s.input.enable_subagents = false;
        s.input.mcp_server_ids.clear();
        s.input.search_mode = crate::Search::Off;
        for name in names {
            let contracts = s.discover_enabled(&load(name), &defs, true).unwrap();
            assert_eq!(contracts["tools"], json!([]));
            assert_eq!(
                unpack(&query(name), &s.definitions(&defs, true))
                    .function
                    .name,
                WRAPPER
            );
        }
        s.input.search_mode = crate::Search::Required;
        assert!(matches!(
            s.discover_enabled(&load("web_search"), &defs, true),
            Err(ToolError::Denied)
        ));
        assert_eq!(
            unpack(&query("web_search"), &s.definitions(&defs, true))
                .function
                .name,
            WRAPPER
        );
    }
    #[test]
    fn envelope_is_not_a_back_door_to_privileged_or_external_calls() {
        let (_, mut s, defs) = setup();
        for args in [
            json!({"name":"update_5","arguments":"{}"}),
            json!({"name":"update_5","arguments":{},"credential":"x"}),
            json!({"name":"call_mcp_tool","arguments":{}}),
            json!({"name":"invoke_tool","arguments":{"name":"update_5","arguments":{}}}),
            json!({"name":"web_search","arguments":{}}),
            json!({"name":"delegate_tasks","arguments":{}}),
        ] {
            let inner = unpack(&call(WRAPPER, args), &s.definitions(&defs, false));
            assert_eq!(inner.function.name, WRAPPER);
            assert!(matches!(s.locate(&inner, &defs), Err(ToolError::Invalid)));
        }
    }
}
