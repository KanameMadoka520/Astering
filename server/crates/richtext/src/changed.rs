use super::*;

/// A nonempty edit that renders to nothing (e.g. a raw HTML block)
/// must not become an accidental clear. Clients can explicitly clear a
/// description using an empty or whitespace-only text property.
pub fn render(incoming: &str, names: &BTreeMap<String, String>) -> io::Result<String> {
    let output = html(incoming, names)?;
    if output.is_empty() && !incoming.trim().is_empty() {
        return Err(invalid());
    }
    Ok(output)
}

/// Compare a wire edit with the editor HTML. Repeated calendar saves must
/// not discard styles or attributes which Markdown cannot represent.
pub fn changed(stored_html: &str, incoming: &str) -> io::Result<bool> {
    check(incoming)?;
    let stored = markdown(stored_html)?;
    if stored == incoming {
        return Ok(false);
    }
    // A client may use alternate emphasis, bullet or newline conventions.
    // Normalize after parsing so indentation still creates a code block.
    // Mention resolution is unnecessary here: both forms reduce to @username.
    let parsed = render(incoming, &BTreeMap::new())?;
    let canonical = markdown(&parsed)?;
    Ok(normalize(&stored) != normalize(&canonical))
}

fn normalize(value: &str) -> String {
    value.trim().replace("\r\n", "\n").replace('\r', "\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unchanged_text_retains_editor_only_markup() {
        let article = r#"<p><strong>Alpha</strong> <span style="color:red">雪线</span></p>"#;
        for same in ["**Alpha** 雪线", "__Alpha__ 雪线\r\n"] {
            assert!(!changed(article, same).unwrap());
        }
        for other in ["Alpha 雪线", "**Alpha** 海岸", ""] {
            assert!(changed(article, other).unwrap());
        }
        assert!(!changed("<ul><li>one</li><li>two</li></ul>", "* one\r\n* two").unwrap());
    }

    #[test]
    fn reject_implicit_clear_but_allow_blank_description() {
        for input in ["", "  ", "\t\r\n"] {
            assert!(changed("<p>kept</p>", input).unwrap());
            assert!(render(input, &BTreeMap::new()).unwrap().is_empty());
        }
        let block = "<p>standalone HTML block</p>";
        assert!(changed("<p>kept</p>", block).is_err());
        assert!(changed("", block).is_err());
        assert!(render(block, &BTreeMap::new()).is_err());
    }

    #[test]
    fn distinguish_indentation_and_reject_invalid_wire_text() {
        assert!(changed("<p>line</p>", "    line").unwrap());
        assert!(changed("<p>line</p>", "line\0").is_err());
        assert!(changed("", &"x".repeat(MAX + 1)).is_err());
    }
}
