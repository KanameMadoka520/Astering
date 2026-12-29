//! Decode the project stream directly from the ZIP. A task may precede the
//! project's id, buckets and views. Keep typed tasks, not a document-sized DOM.
use super::{Backup, INVALID, LARGE, MIB, Problem, Project, Result, Task, Value};
use serde::de::{DeserializeSeed, Deserializer, Error, MapAccess, SeqAccess, Visitor};
use serde_json::value::RawValue;
use std::{
    cell::Cell,
    fmt,
    io::{self, BufReader, Read},
};

const RECORD: usize = 16 * MIB;
const BUFFER: usize = 32 * 1024;

// Limit reads *during* deserialization too. Otherwise a single invalid raw
// value could allocate the entire archive's budget before the size check.
// BufReader can carry up to BUFFER bytes across one record boundary.
struct Window<'a, R> {
    input: R,
    left: &'a Cell<usize>,
}
impl<R: Read> Read for Window<'_, R> {
    fn read(&mut self, out: &mut [u8]) -> io::Result<usize> {
        let cap = self.left.get().min(out.len());
        if cap == 0 && !out.is_empty() {
            return Err(io::Error::other("import record too large"));
        }
        let n = self.input.read(&mut out[..cap])?;
        self.left.set(self.left.get() - n);
        Ok(n)
    }
}

struct Decoder<'a, 'z> {
    backup: &'a mut Backup<'z>,
    left: &'a Cell<usize>,
    failure: Option<Problem>,
    // Check both arrays during decoding. The writer also checks the actual
    // view × task expansion including missing positions and stale entries.
    positions: usize,
    assignments: usize,
}

impl Decoder<'_, '_> {
    fn accept<T, E: Error>(&mut self, value: Result<T>) -> std::result::Result<T, E> {
        value.map_err(|problem| {
            self.failure = Some(problem);
            E::custom("invalid import record")
        })
    }

    fn next_record(&self) {
        self.left.set(RECORD + BUFFER);
    }

    fn charge<E: Error>(&mut self) -> std::result::Result<(), E> {
        let value = self.backup.charge(1);
        self.accept(value)
    }
}

struct Node {
    project: Project,
    children: Vec<Node>,
}

impl Node {
    fn append(self, parent: Option<i64>, result: &mut Vec<Project>) {
        let Self {
            mut project,
            children,
        } = self;
        let id = project.id;
        project.parent = parent.or(project.parent);
        result.push(project);
        for child in children {
            child.append(Some(id), result);
        }
    }
}

#[derive(Default)]
struct Section {
    fields: serde_json::Map<String, Value>,
    tasks: Vec<Task>,
    buckets: Vec<Option<i64>>,
    layout: super::views::Rows,
    children: Vec<Node>,
}

enum Kind {
    Task,
    Position,
    Assignment,
}
enum Rows<'a> {
    Projects {
        target: &'a mut Vec<Node>,
        top: bool,
    },
    Records(Kind, &'a mut Section),
}

struct Sequence<'a, 'b, 'z> {
    decoder: &'a mut Decoder<'b, 'z>,
    rows: Rows<'a>,
}

impl<'de> DeserializeSeed<'de> for Sequence<'_, '_, '_> {
    type Value = ();
    fn deserialize<D: Deserializer<'de>>(self, de: D) -> std::result::Result<(), D::Error> {
        de.deserialize_any(self)
    }
}

impl<'de> Visitor<'de> for Sequence<'_, '_, '_> {
    type Value = ();
    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("a list of projects or tasks")
    }
    fn visit_unit<E: Error>(self) -> std::result::Result<(), E> {
        // Empty nested lists in .81 were often encoded as null.
        if matches!(self.rows, Rows::Projects { top: true, .. }) {
            return Err(E::custom("missing project list"));
        }
        Ok(())
    }
    fn visit_seq<S: SeqAccess<'de>>(self, mut seq: S) -> std::result::Result<(), S::Error> {
        let d = self.decoder;
        match self.rows {
            Rows::Projects { target, top } => {
                while let Some(part) = seq.next_element_seed(&mut *d)? {
                    let header = Value::Object(part.fields);
                    // Favorites in .81 is a virtual project with no rows.
                    if top && header["id"].as_i64() == Some(-1) {
                        if !part.tasks.is_empty() || !part.children.is_empty() {
                            return d.accept(Err(INVALID));
                        }
                        continue;
                    }
                    let project = d
                        .backup
                        .project(&header, part.tasks, part.buckets, part.layout);
                    target.push(Node {
                        project: d.accept(project)?,
                        children: part.children,
                    });
                }
            }
            Rows::Records(kind, part) => loop {
                d.next_record();
                let Some(raw) = seq.next_element::<Box<RawValue>>()? else {
                    break;
                };
                if raw.get().len() > RECORD {
                    return d.accept(Err(LARGE));
                }
                let row: Value = serde_json::from_str(raw.get()).map_err(S::Error::custom)?;
                drop(raw);
                match kind {
                    Kind::Task => {
                        d.charge()?;
                        let typed = d.backup.task(&row);
                        part.tasks.push(d.accept(typed)?);
                        part.buckets.push(row["bucket_id"].as_i64());
                    }
                    Kind::Position if d.positions > 0 => {
                        d.positions -= 1;
                        part.layout.position(&row);
                    }
                    Kind::Assignment if d.assignments > 0 => {
                        d.assignments -= 1;
                        part.layout.assignment(&row);
                    }
                    _ => return d.accept(Err(LARGE)),
                }
            },
        }
        Ok(())
    }
}

impl<'de> DeserializeSeed<'de> for &mut Decoder<'_, '_> {
    type Value = Section;
    fn deserialize<D: Deserializer<'de>>(self, de: D) -> std::result::Result<Section, D::Error> {
        self.next_record();
        de.deserialize_map(self)
    }
}

impl<'de> Visitor<'de> for &mut Decoder<'_, '_> {
    type Value = Section;
    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("a project with optional tasks and child projects")
    }
    fn visit_map<M: MapAccess<'de>>(self, mut map: M) -> std::result::Result<Section, M::Error> {
        self.charge()?;
        let mut section = Section::default();
        let mut header_bytes = 0usize;
        loop {
            self.next_record();
            let Some(name) = map.next_key::<String>()? else {
                break;
            };
            header_bytes += name.len();
            if header_bytes > RECORD {
                return self.accept(Err(LARGE));
            }
            if section.fields.contains_key(&name) {
                return self.accept(Err(INVALID));
            }
            let rows = match name.as_str() {
                "tasks" => Rows::Records(Kind::Task, &mut section),
                "positions" => Rows::Records(Kind::Position, &mut section),
                "task_buckets" => Rows::Records(Kind::Assignment, &mut section),
                "child_projects" => Rows::Projects {
                    target: &mut section.children,
                    top: false,
                },
                _ => {
                    let raw: Box<RawValue> = map.next_value()?;
                    header_bytes += raw.get().len();
                    if header_bytes > RECORD {
                        return self.accept(Err(LARGE));
                    }
                    let value = serde_json::from_str(raw.get()).map_err(M::Error::custom)?;
                    section.fields.insert(name, value);
                    continue;
                }
            };
            map.next_value_seed(Sequence {
                decoder: self,
                rows,
            })?;
            section.fields.insert(name, Value::Null);
        }
        Ok(section)
    }
}

pub(super) fn read(backup: &mut Backup<'_>, items: usize) -> Result<Vec<Project>> {
    // Independent cursor on the same borrowed ZIP bytes. Reading a task's
    // file must never seek the active data.json decompressor.
    let mut source = backup.source.clone();
    let file = source.by_name("data.json").map_err(|_| INVALID)?;
    if !file.is_file() || file.encrypted() || file.is_symlink() {
        return Err(INVALID);
    }
    let size = usize::try_from(file.size()).map_err(|_| LARGE)?;
    backup.bytes = backup.bytes.checked_sub(size).ok_or(LARGE)?;
    let left = Cell::new(RECORD + BUFFER);
    let mut input = file.take(size as u64 + 1);
    let window = Window {
        input: &mut input,
        left: &left,
    };
    let mut de = serde_json::Deserializer::from_reader(BufReader::with_capacity(BUFFER, window));
    let mut roots = vec![];
    let mut decoder = Decoder {
        backup,
        left: &left,
        failure: None,
        positions: items,
        assignments: items,
    };
    let parsed = Sequence {
        decoder: &mut decoder,
        rows: Rows::Projects {
            target: &mut roots,
            top: true,
        },
    }
    .deserialize(&mut de)
    .and_then(|_| de.end());
    if parsed.is_err() {
        return Err(decoder
            .failure
            .unwrap_or(if left.get() == 0 { LARGE } else { INVALID }));
    }
    // Reading through actual EOF also checks the ZIP CRC and trailing JSON.
    if input.limit() != 1 {
        return Err(INVALID);
    }
    let mut projects = vec![];
    for root in roots {
        root.append(None, &mut projects);
    }
    Ok(projects)
}
