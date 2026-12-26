//! Schema 1 canonical JSON. Field order, whitespace, zero dates, HTML escaping
//! and floating point notation are persisted data, shared with the Go client.
//! Keep DTOs separate from mutable database rows and public API expansions.
use super::*;
use serde_json::ser::{Formatter, Serializer};
use std::io::{self, Write};

struct Format;
impl Formatter for Format {
    fn write_string_fragment<W: Write + ?Sized>(
        &mut self,
        w: &mut W,
        value: &str,
    ) -> io::Result<()> {
        let mut start = 0;
        for (i, c) in value.char_indices() {
            let escape = match c {
                '<' => br"\u003c",
                '>' => br"\u003e",
                '&' => br"\u0026",
                '\u{2028}' => br"\u2028",
                '\u{2029}' => br"\u2029",
                _ => continue,
            };
            w.write_all(&value.as_bytes()[start..i])?;
            w.write_all(escape)?;
            start = i + c.len_utf8();
        }
        w.write_all(&value.as_bytes()[start..])
    }
    fn write_f64<W: Write + ?Sized>(&mut self, w: &mut W, n: f64) -> io::Result<()> {
        // Go uses shortest-round-trip decimal, switching to exponents
        // only outside [1e-6,1e21). Keep short decimals and negative zero.
        let mut buf = ryu::Buffer::new();
        let s = buf.format_finite(n);
        let Some((mantissa, exponent)) = s.split_once('e') else {
            return w.write_all(s.strip_suffix(".0").unwrap_or(s).as_bytes());
        };
        let exp = exponent.parse::<i32>().map_err(io::Error::other)?;
        if !(-6..21).contains(&exp) {
            return write!(w, "{mantissa}e{exp:+}");
        }
        if n.is_sign_negative() {
            w.write_all(b"-")?;
        }
        let digits = mantissa.trim_start_matches('-').replace('.', "");
        let boundary = exp + 1;
        if boundary <= 0 {
            write!(w, "0.{}{digits}", "0".repeat((-boundary) as usize))
        } else if boundary as usize >= digits.len() {
            write!(
                w,
                "{digits}{}",
                "0".repeat(boundary as usize - digits.len())
            )
        } else {
            let (a, b) = digits.split_at(boundary as usize);
            write!(w, "{a}.{b}")
        }
    }
}

pub(super) fn encode(value: &impl Serialize) -> Result<Vec<u8>> {
    let mut raw = Vec::new();
    value
        .serialize(&mut Serializer::with_formatter(&mut raw, Format))
        .map_err(|_| CORRUPT)?;
    Ok(raw)
}

#[derive(Deserialize)]
struct Instant(chrono::DateTime<Utc>);
impl Serialize for Instant {
    fn serialize<S: serde::Serializer>(&self, s: S) -> std::result::Result<S::Ok, S::Error> {
        let t = self.0;
        if t.timestamp_subsec_nanos() == 0 {
            s.serialize_str(&t.format("%Y-%m-%dT%H:%M:%SZ").to_string())
        } else {
            let frac = format!("{:09}", t.timestamp_subsec_nanos());
            s.serialize_str(&format!(
                "{}.{}Z",
                t.format("%Y-%m-%dT%H:%M:%S"),
                frac.trim_end_matches('0')
            ))
        }
    }
}

#[derive(Serialize, Deserialize, Default)]
#[serde(default)]
struct Filter {
    s: String,
    sort_by: Option<Vec<String>>,
    order_by: Option<Vec<String>>,
    filter: String,
    filter_include_nulls: bool,
}
#[derive(Serialize, Deserialize)]
struct Column {
    #[serde(default)]
    title: String,
    filter: Option<Filter>,
}

macro_rules! schema {
    ($($kind:literal => $name:ident {$($field:ident : $ty:ty),*}),+ $(,)?)=>{
        $(
            #[derive(Serialize,Deserialize)]
            #[serde(deny_unknown_fields)]
            struct $name {$( $field:$ty, )*}
        )+
        pub(super) const KINDS:&[&str]=&[$($kind,)+];
        pub(super) fn canonical(kind:&str,raw:&[u8])->Result<Vec<u8>>{
            match kind {
                $($kind=>encode(&serde_json::from_slice::<$name>(raw).map_err(|_|CORRUPT)?),)+
                _=>Err(CORRUPT)
            }
        }
    }
}
schema!(
    "project"=>Project {title:String,description:String,identifier:String,hex_color:String,background_file_id:i64,background_blur_hash:String},
    "task"=>Task {id:i64,title:String,description:String,project_id:i64,done:bool,done_at:Instant,due_date:Instant,repeat_after:i64,
        repeat_mode:i32,priority:i64,start_date:Instant,end_date:Instant,all_day:bool,all_day_start:String,all_day_end:String,
        hex_color:String,percent_done:f64,index:i64,cover_image_attachment_id:i64,created:Instant,creator_id:i64,calendar_uid:String},
    "announcement"=>Announcement {project_id:i64,title:String,content:String},
    "view"=>View {id:i64,project_id:i64,title:String,view_kind:String,filter:Option<Filter>,position:f64,bucket_configuration_mode:String,
        bucket_configuration:Option<Vec<Option<Column>>>,default_bucket_id:i64,done_bucket_id:i64},
    "bucket"=>Bucket {id:i64,project_view_id:i64,title:String,limit:i64,position:f64},
    "position"=>Placement {task_id:i64,view_id:i64,bucket_id:i64,position:f64,repeat_return_mode:String,repeat_return_bucket_id:i64},
    "attachment"=>Attachment {id:i64,task_id:i64,file_id:i64,name:String,mime:String,size:i64,created_by_id:i64,created:Instant},
    "routine"=>Routine {task_id:i64,enabled:bool,paused:bool,timezone:String,period:String,reset_hour:i32,reset_minute:i32,week_start:i32,
        month_day:i32,target:i64,unit:String},
    "assignee"=>Assignee {task_id:i64,other_id:i64},
    "label"=>Label {task_id:i64,other_id:i64},
    "reminder"=>Reminder {task_id:i64,reminder:Instant,relative_period:i64,relative_to:String},
    "relation"=>Relation {task_id:i64,other_id:i64,relation_kind:String}
);

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn canonical_decimals_and_timestamps() {
        assert_eq!(
            String::from_utf8(
                encode(&[0.0, -0.0, 0.000001, 1.1e-6, 1e-7, 1e21, 1e20, 123.5]).unwrap()
            )
            .unwrap(),
            "[0,-0,0.000001,0.0000011,1e-7,1e+21,100000000000000000000,123.5]"
        );
        let raw=br#"{"task_id":7,"relative_period":0,"relative_to":"<&>","reminder":"2030-01-02T03:04:05.321900+00:00"}"#;
        assert_eq!(canonical("reminder",raw).unwrap(),br#"{"task_id":7,"reminder":"2030-01-02T03:04:05.3219Z","relative_period":0,"relative_to":"\u003c\u0026\u003e"}"#);
        assert!(canonical("label", br#"{"task_id":1,"other_id":4,"permissions":true}"#).is_err());
    }
}
