//! .81's spelling of query strings and GFM tables. Keep these changes local
//! to HTML nodes. Rewriting the whole document could corrupt literal code.
use super::*;
use htmd::{
    HtmlToMarkdownBuilder,
    element_handler::{Context, HandlerResult},
};
use std::{
    fmt::Write,
    sync::atomic::{AtomicUsize, Ordering},
};

pub(crate) fn configure(builder: HtmlToMarkdownBuilder) -> HtmlToMarkdownBuilder {
    let remaining = AtomicUsize::new(MAX);
    builder
        .add_handler(vec!["a", "img"], link)
        .add_handler(vec!["p"], paragraph)
        .add_handler(vec!["table"], move |h: &dyn Handlers, e: &Element| {
            table(h, e, &remaining)
        })
}

// htmd escapes every ampersand. A space cannot start an entity, so .81
// writes a bare '&' there. Only inspect text ranges of the rendered paragraph.
// A literal backslash in editor content creates multiple backslashes here.
fn paragraph(h: &dyn Handlers, e: &Element) -> Option<HandlerResult> {
    let mut result = h.fallback(e)?;
    let input = result.content.as_str();
    if e.context.literal || !input.contains(r"\&") {
        return Some(result);
    }
    let bytes = input.as_bytes();
    let mut out = String::new();
    let mut copied = 0;
    for (event, span) in Parser::new(input).into_offset_iter() {
        if !matches!(event, Event::Text(_)) {
            continue;
        }
        for (offset, _) in input[span.clone()].match_indices('&') {
            let at = span.start + offset;
            if at > copied
                && bytes[at - 1] == b'\\'
                && (at < 2 || bytes[at - 2] != b'\\')
                && bytes.get(at + 1).is_some_and(u8::is_ascii_whitespace)
            {
                out.push_str(&input[copied..at - 1]);
                copied = at;
            }
        }
    }
    if copied > 0 {
        out.push_str(&input[copied..]);
        result.content = out;
    }
    Some(result)
}

fn link(h: &dyn Handlers, e: &Element) -> Option<HandlerResult> {
    let mut result = h.fallback(e)?;
    let key = if e.tag == "a" { "href" } else { "src" };
    // Only undo escaping of query separators. Preserve escapes for entity
    // references (&copy; etc.) and keep the original label/title untouched.
    if let Some(url) = e.node.attr(key)
        && url.contains('?')
        && url.contains('&')
        && !url.contains(['\\', '(', ')', '\n', '\r', ' '])
    {
        static PARAMETER: LazyLock<Regex> =
            LazyLock::new(|| Regex::new(r"\\&([A-Za-z0-9._~%-]+=)").expect("constant query key"));
        let destination = format!("]({}", url.replace('&', r"\&"));
        if let Some(start) = result.content.rfind(&destination) {
            let end = start + destination.len();
            result
                .content
                .replace_range(start..end, &PARAMETER.replace_all(&destination, "&$1"));
        }
    }
    Some(result)
}

#[derive(Default)]
struct Column {
    width: usize,
    left: bool,
    right: bool,
}

fn table(h: &dyn Handlers, e: &Element, remaining: &AtomicUsize) -> Option<HandlerResult> {
    let mut rows = Vec::new();
    let mut columns = Vec::<Column>::new();
    let mut caption = String::new();
    for section in e.node.children().iter() {
        match section.tag_name() {
            Some("caption") => caption = h.walk_children_content(&section, Context::BLOCK),
            Some("thead" | "tbody" | "tfoot") => {}
            _ => continue,
        }
        for row in section
            .children()
            .iter()
            .filter(|n| n.tag_name() == Some("tr"))
        {
            let mut cells = Vec::new();
            for cell in row
                .children()
                .iter()
                .filter(|n| matches!(n.tag_name(), Some("th" | "td")))
            {
                let content = h.walk_children_content(&cell, Context::INLINE);
                let text = content.trim().replace('\n', " ").replace('|', "\\|");
                if cells.len() == columns.len() {
                    let align = cell.attr("align");
                    columns.push(Column {
                        width: 1,
                        left: matches!(align.as_deref(), Some("left" | "center")),
                        right: matches!(align.as_deref(), Some("right" | "center")),
                    });
                }
                let col = &mut columns[cells.len()];
                col.width = col.width.max(text.chars().count());
                cells.push(text);
            }
            if !cells.is_empty() {
                rows.push(cells);
            }
        }
    }
    if rows.is_empty() {
        return h.fallback(e);
    }
    // A single wide cell multiplied by thousands of small rows can exceed
    // the document budget before validation. Check the padded size first.
    // Handlers have no error channel. NUL is rejected by check() on output.
    let width = 2 + columns.iter().map(|col| col.width + 3).sum::<usize>();
    let size = width.saturating_mul(rows.len() + 1);
    if remaining
        .try_update(Ordering::Relaxed, Ordering::Relaxed, |n| {
            n.checked_sub(size)
        })
        .is_err()
    {
        return Some("\0".into());
    }
    let mut out = String::from("\n\n");
    for (index, row) in rows.iter().enumerate() {
        out.push('|');
        for (i, col) in columns.iter().enumerate() {
            let text = row.get(i).map_or("", String::as_str);
            write!(out, " {text:width$} |", width = col.width).expect("string writer");
        }
        out.push('\n');
        if index == 0 {
            out.push('|');
            for col in &columns {
                out.push(if col.left { ':' } else { '-' });
                out.extend(std::iter::repeat_n('-', col.width));
                out.push(if col.right { ':' } else { '-' });
                out.push('|');
            }
            out.push('\n');
        }
    }
    out.push('\n');
    if !caption.trim().is_empty() {
        out.push_str(caption.trim());
        out.push_str("\n\n");
    }
    Some(out.into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn paragraph_ampersands_leave_literals_entities_and_links_alone() {
        let doc = r#"<p>甲 &amp; text <strong>雪 &amp; 风</strong> <code>\&amp; x</code> \&amp; x &amp;copy; <a href="/?q=a&amp;b=c">go</a></p>"#;
        let md = markdown(doc).unwrap();
        assert_eq!(
            md,
            r"甲 & text **雪 & 风** `\& x` \\\& x \&copy; [go](/?q=a&b=c)"
        );
        assert_eq!(
            markdown("<p>Test <strong>你好</strong> &amp; text</p><p>More</p>").unwrap(),
            "Test **你好** & text\n\nMore"
        );
        assert_eq!(
            markdown(r"<pre><code>\&amp; text</code></pre>").unwrap(),
            "```\n\\& text\n```"
        );
    }

    #[test]
    fn query_separators_in_urls_only() {
        let doc = r#"<p><a href="https://docs.example.test/ice?q=a&amp;b=c">Go</a> <img src="/ice.png?q=1&amp;size=2" alt="图"></p>"#;
        assert_eq!(
            markdown(doc).unwrap(),
            "[Go](https://docs.example.test/ice?q=a&b=c) ![图](/ice.png?q=1&size=2)"
        );
        let doc = r#"<p><a href="/?q=test&amp;copy;&amp;x=y"><code>\&amp;x=y</code></a></p>"#;
        assert_eq!(markdown(doc).unwrap(), r"[`\&x=y`](/?q=test\&copy;&x=y)");
    }

    #[test]
    fn aligned_table_preserves_cells_and_rejects_excessive_padding() {
        let text = "| A | B |\n|---|---|\n| 甲 | 乙 |";
        assert_eq!(
            markdown(&html(text, &Default::default()).unwrap()).unwrap(),
            text
        );
        let doc = "<table><tr><th align='right'>A</th><th>B</th></tr><tr><td>一|二</td><td>**</td></tr></table>";
        let out = markdown(doc).unwrap();
        assert!(out.contains("|-----:|") && out.contains("一\\|二"), "{out}");
        let doc = format!(
            "<table><tr><th>{}</th></tr>{}</table>",
            "a".repeat(2000),
            "<tr><td>b</td></tr>".repeat(500)
        );
        assert!(markdown(&doc).is_err());
    }
}
