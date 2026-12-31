//! Keep private journal tools out of the default profile and of the
//! project's model schema. Only discovery of an allowed tool loads its fields.
use super::*;

pub(super) fn field(name: &str, key: &str) -> Value {
    let sleep = name.ends_with("_sleep");
    match key {
        "kind" if sleep => json!({"type":"string","enum":["night","nap","other"]}),
        "kind" => json!({"type":"string","enum":["breakfast","lunch","dinner","snack","water"]}),
        "start_local" | "end_local" | "local_time" => json!({
            "type":"string","minLength":16,"maxLength":16,
            "pattern":"^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}$",
            "description":"Local YYYY-MM-DDTHH:mm in the user's timezone. No UTC offset."
        }),
        "description" => {
            json!({"type":"string","maxLength":if sleep {1000} else {2000},"description":"Plain text. Retain the user's actual notes and portions."})
        }
        "water_ml" => {
            json!({"type":"integer","minimum":1,"maximum":5000,"description":"Explicit millilitres of water. With a meal this creates a separate water entry in the same operation."})
        }
        "kcal" => {
            json!({"type":"integer","minimum":1,"maximum":99999,"description":"Only if the user explicitly supplied the number. Never store a model estimate as a manual value."})
        }
        "clear_kcal" | "clear_photo" | "clear_quality" | "include_sleep" => {
            json!({"type":"boolean"})
        }
        "quality" => json!({"type":"integer","minimum":1,"maximum":5}),
        "per_page" => json!({"type":"integer","minimum":1,"maximum":20}),
        "attachment_id" => {
            let mut field = schema(key);
            field["description"] = "Exact sent image ID from this chat or list_chat_attachments. Never send a URL, Drive ID or base64.".into();
            field
        }
        "attachment_ids" => json!({
            "type":"array","minItems":1,"maxItems":astering_conversations::MAX_CHAT_ATTACHMENTS,
            "uniqueItems":true,"items":schema("attachment_id"),
            "description":"Exact sent image IDs for the same meal, in the intended order. Do not mix with attachment_id or clear_photo. For an update, replace the same number of leading photos and preserve any remaining photos. Never send URLs, Drive IDs or base64."
        }),
        _ => schema(key),
    }
}
pub(super) fn entries() -> Vec<Definition> {
    let date = ["date_from", "date_until", "page", "per_page"];
    let rows = ["id", "date_from", "date_until", "page", "per_page"];
    let rev = ["id", "expected_revision"];
    vec![
        entry(
            "log_wellness",
            "休养生息 饮食打卡 餐食照片 早餐 午餐 晚餐 加餐 喝水 饮水 记一餐 · Log my meal (description or chat images) and/or water. Use attachment_ids for photos of the same meal. With a meal, water_ml adds a separate drink. Water alone requires kind=water and water_ml. Omit local_time for now. Ask when ambiguous. Never log advice or a question.",
            &[
                "kind",
                "description",
                "water_ml",
                "kcal",
                "attachment_id",
                "attachment_ids",
                "local_time",
            ],
            &["kind"],
            true,
        ),
        entry(
            "list_wellness_entries",
            "休养生息 饮食饮水 打卡记录 查询 · List my meal and water entries by ID or inclusive local dates (today by default, up to 400 days). Read before correcting.",
            &rows,
            &[],
            false,
        ),
        entry(
            "get_wellness_summary",
            "休养生息 饮食喝水 热量统计 每日 周报 月报 趋势 · Summarize my logged meals, water and calorie coverage by inclusive local date, up to 400 days. Unlogged days are unknown.",
            &date,
            &[],
            false,
        ),
        entry(
            "update_wellness_entry",
            "休养生息 修改餐饮 饮食喝水更正 替换照片 · Correct one of my existing entries by current revision. Do not mix meal and water. Only pass changed fields.",
            &[
                "id",
                "expected_revision",
                "kind",
                "description",
                "water_ml",
                "kcal",
                "attachment_id",
                "attachment_ids",
                "local_time",
                "clear_kcal",
                "clear_photo",
            ],
            &rev,
            true,
        ),
        entry(
            "delete_wellness_entry",
            "休养生息 删除撤销 餐饮饮水记录 · Remove one of my entries, its photos and comments only on explicit request after reading the current revision.",
            &rev,
            &rev,
            true,
        ),
        entry(
            "log_wellness_sleep",
            "休养生息 记录睡眠 入睡 起床 晚睡 午睡 小睡 · Log my sleep with explicit local start and end. Use both calendar dates across midnight. Quality is optional (1–5).",
            &["kind", "start_local", "end_local", "quality", "description"],
            &["kind", "start_local", "end_local"],
            true,
        ),
        entry(
            "list_wellness_sleep",
            "休养生息 睡眠记录 睡眠时长 休息 午睡 · Read my own sleep by ID or wake-up dates (today by default).",
            &rows,
            &[],
            false,
        ),
        entry(
            "update_wellness_sleep",
            "休养生息 修改睡眠 作息更正 · Edit one of my sleep entries at its current revision. Only pass changed fields.",
            &[
                "id",
                "expected_revision",
                "kind",
                "start_local",
                "end_local",
                "quality",
                "clear_quality",
                "description",
            ],
            &rev,
            true,
        ),
        entry(
            "delete_wellness_sleep",
            "休养生息 删除睡眠 · Remove my sleep entry only on explicit request after checking revision.",
            &rev,
            &rev,
            true,
        ),
        entry(
            "list_wellness_reviews",
            "休养生息 复盘记录 日报 周报 月报 长期建议 · List my saved Arona reviews, newest first. Optional dates filter overlapping periods.",
            &date,
            &[],
            false,
        ),
        entry(
            "get_wellness_report_data",
            "休养生息 饮食喝水 睡眠 长期建议 日周月年复盘 · Compare my logged food and hydration with an equal preceding interval, with optional sleep. Supply inclusive local dates (up to 3660 days). Recorded days only. No model call or archived report.",
            &["date_from", "date_until", "include_sleep"],
            &["date_from", "date_until"],
            false,
        ),
        entry(
            "get_wellness_review",
            "休养生息 查看复盘 过去总结 · Read one of my saved reviews. Stored figures reflect the time of generation.",
            &["id"],
            &["id"],
            false,
        ),
    ]
}
