use super::{ERROR, StatusCode, Value, json, native};

const MODULES: &str = "Enabled Astering services. administration provides instance management, invitations adds invite links, time_tracking provides personal time entries, and activity_log indicates configured event logging. The caller still needs authorization.";
const ROLE: &str = "Requires an active human instance administrator and the administration module.";
const INVITE: &str =
    "Requires an active human instance administrator and both administration and invitations.";
const TARGET: &str = "Self-targeted changes and changes to protected operators are forbidden.";

pub(super) fn describe(doc: &mut Value, v2: bool) -> Result<(), StatusCode> {
    let schemas = if v2 {
        &mut doc["components"]["schemas"]
    } else {
        &mut doc["definitions"]
    };
    let schema = |key| {
        if v2 {
            key
        } else {
            match key {
                "VikunjaInfos" => "shared.VikunjaInfos",
                "AdminUser" => "shared.AdminUser",
                "Overview" => "models.Overview",
                "Project" => "models.Project",
                "AdminOwnerPatchBody" => "admin.OwnerPatch",
                "AdminIsAdminPatchBody" => "admin.IsAdminPatch",
                "AdminStatusPatchBody" => "admin.StatusPatch",
                "CreateUserBody" => "models.CreateUserBody",
                _ => key,
            }
        }
    };
    let standard: Vec<_> = astering_identity::Modules::STANDARD.split(',').collect();
    for key in ["VikunjaInfos", "Overview"] {
        let model = &mut schemas[schema(key)];
        model["properties"]["astering_modules"] = json!({
            "description":MODULES,"readOnly":true,"type":"array","uniqueItems":true,"example":standard,
            "items":{"type":"string","enum":["administration","invitations","time_tracking","activity_log"]}
        });
        if v2 {
            model["required"] = json!(["astering_modules"]);
        }
    }
    let old = &mut schemas[schema("VikunjaInfos")]["properties"]["enabled_pro_features"];
    *old = json!({"type":"array","readOnly":true,"maxItems":0,"example":[],"items":{"type":"string"},
        "description":"Deprecated compatibility field for .81 clients. Always empty. Use astering_modules."});
    if v2 {
        old["deprecated"] = json!(true);
    }
    // ReDoc invents data for every optional field unless given an example.
    // Keep the historical response shape readable without advertising it.
    let overview = json!({
        "users":4,"projects":3,"tasks":12,"teams":1,"astering_modules":standard,
        "shares":{"user_shares":2,"team_shares":1,"link_shares":0}
    });
    schemas[schema("Overview")]["example"] = overview.clone();
    let options = &mut schemas[schema("Overview")]["properties"];
    options["tasks"]["description"] = json!("Total number of tasks excluding deleted tasks.");
    let legacy = &mut options["license"];
    let reference = legacy["$ref"].as_str().ok_or(ERROR)?;
    *legacy = json!({"allOf":[{"$ref":reference}],"readOnly":true,
        "description":"Historical .81 instance metadata. Astering omits this field."});
    if v2 {
        legacy["deprecated"] = json!(true);
        schemas["Info"]["deprecated"] = json!(true);
        schemas["Info"]["description"] = json!(
            "Historical .81 response shape. For available Astering services read /info and use astering_modules."
        );
    }
    let project = &mut schemas[schema("Project")]["properties"];
    project["owner_default"] = json!({"type":"boolean","readOnly":true,
        "description":"In administrative project views, true if this is the current owner's default project. Transfer is blocked until the owner selects another default."});
    project["owner_protected"] = json!({"type":"boolean","readOnly":true,
        "description":"Included in administrative project listings. True if the current owner is a protected deployment operator. Such projects cannot be transferred through administration."});
    let admin = &mut schemas[schema("AdminUser")];
    admin["properties"]["is_protected"] = json!({"type":"boolean","readOnly":true,
        "description":"True for a protected deployment operator. Self-targeted changes are also blocked regardless of this flag."});
    if v2 {
        // Swagger 2 forbids read-only fields in a required list.
        admin["required"] = json!(["is_protected"]);
    }
    let owner = &mut schemas[schema("AdminOwnerPatchBody")];
    owner["required"] = json!(["owner_id"]);
    owner["properties"]["expected_owner_id"] = json!({"type":"integer","format":"int64",
        "description":"Optional current owner ID from the last read. A mismatch returns 409 and leaves ownership unchanged."});
    let role = &mut schemas[schema("AdminIsAdminPatchBody")];
    role["required"] = json!(["is_admin"]);
    role["properties"]["is_admin"] =
        json!({"type":"boolean","description":"Grant or remove the instance administrator role."});
    let status = &mut schemas[schema("AdminStatusPatchBody")];
    status["required"] = json!(["status"]);
    status["properties"]["status"] = json!({"type":"integer","enum":[0,1,2,3],
        "description":"Account status. 0 active, 1 awaiting email confirmation, 2 disabled, 3 locked."});
    schemas[schema("CreateUserBody")]["required"] = json!(["username", "email", "password"]);
    if v2 {
        schemas["AdminSetPasswordBody"]["required"] = json!(["new_password"]);
    }
    let response = &mut doc["paths"]["/admin/overview"]["get"]["responses"]["200"];
    if v2 {
        response["content"]["application/json"]["example"] = overview;
    } else {
        response["examples"]["application/json"] = overview;
    }
    for (path, methods) in doc["paths"].as_object_mut().ok_or(ERROR)? {
        let module = native::module(path);
        if !matches!(module, Some("administration" | "invitations"))
            && !path.starts_with("/system/")
        {
            continue;
        }
        for (verb, op) in methods.as_object_mut().ok_or(ERROR)? {
            if path != "/invite-links/check" {
                op["security"] = json!([{"JWTKeyAuth":[]}]);
            }
            if let Some(module) = module {
                op["x-astering-module"] = json!(module);
                operation(path, verb, op);
            }
        }
    }
    Ok(())
}

fn operation(path: &str, verb: &str, op: &mut Value) {
    let description = match (path,verb) {
        ("/admin/overview",_) => format!("{ROLE} Returns counts of accounts, projects, live tasks, teams and shares, plus astering_modules."),
        ("/admin/projects",_) => {
            if let Some(params) = op["parameters"].as_array_mut() {
                for param in params.iter_mut().filter(|v| v["name"]=="s" || v["name"]=="q") {
                    param["description"] = json!("Search project titles or identifiers, or pass comma-separated project IDs.");
                }
            }
            format!("{ROLE} Lists project metadata, including archived projects. Descriptions and private content are omitted. The listing grants no project access.")
        }
        ("/admin/projects/{id}/owner",_) => {
            op["responses"]["403"] = json!({"description":"The current owner is protected."});
            op["responses"]["409"] = json!({"description":"The owner changed or this project is the owner's default."});
            format!("{ROLE} Transfer a project to an active human account with no pending deletion. Send expected_owner_id to guard against a stale selection.")
        }
        ("/admin/users","get") => format!("{ROLE} Lists accounts and protection flags. Search by username or email. Listing is recorded when activity logging is enabled."),
        ("/admin/users","post") => format!("{ROLE} Creates a local account even when public sign-up is disabled. Reserved deployment IDs cannot be provisioned here."),
        ("/admin/users/{id}/admin",_) => format!("{ROLE} {TARGET} Supply is_admin explicitly. A bot cannot be promoted."),
        ("/admin/users/{id}/status",_) => format!("{ROLE} {TARGET} Supply status explicitly. Changing an account to inactive revokes its logins."),
        ("/admin/users/{id}",_) => format!("{ROLE} {TARGET} The default scheduled mode requests deletion by email. Use mode=now for immediate removal."),
        ("/admin/invite-links","get") => format!("{INVITE} Lists invitations without secret tokens."),
        ("/admin/invite-links","post") => format!("{INVITE} Returns the secret token once. Invitations allow registration when public sign-up is disabled."),
        ("/admin/invite-links/{id}",_) => format!("{INVITE} Prevents further use. Existing accounts are unaffected."),
        ("/admin/teams",_) => format!("{INVITE} Lists local teams, including teams the administrator has not joined."),
        ("/invite-links/check",_) => "Public check for a local invitation. Invalid, expired, exhausted or disabled links return 404.".to_owned(),
        _ => format!("{ROLE} {TARGET} {}",op["description"].as_str().unwrap_or_default()),
    };
    op["description"] = json!(description);
}
