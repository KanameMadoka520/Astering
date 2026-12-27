//! .81 stored thumbnails at previews/<file_id>_<size>. New thumbnails are
//! generated in memory. Account for the older objects without issuing four
//! network round trips per original, or exposing an unrelated object's name.
use super::*;
use aws_sigv4::http_request::SignableBody;
use std::collections::{HashMap, HashSet};

pub(super) fn prefix(root: &str) -> String {
    let mut key = String::new();
    if root.starts_with('/') {
        key.push('/');
    }
    for component in root.split('/').filter(|v| !matches!(*v, "" | ".")) {
        key.push_str(component);
        key.push('/');
    }
    key.push_str("previews/");
    key
}

#[derive(Default)]
pub(in crate::drive) struct Usage {
    pub bytes: i64,
    mask: u8,
}

impl Usage {
    pub(in crate::drive) fn count(&self) -> i64 {
        self.mask.count_ones().into()
    }
    fn add(&mut self, slot: usize, bytes: i64) -> Result<()> {
        let bit = 1u8 << slot;
        if self.mask & bit != 0 {
            return Err(BUSY);
        }
        self.bytes = self.bytes.checked_add(bytes).ok_or(BUSY)?;
        self.mask |= bit;
        Ok(())
    }
}

fn canonical(key: &str) -> Option<(i64, usize)> {
    let (id, suffix) = key.split_once('_')?;
    if id.starts_with('0') || !id.bytes().all(|c| c.is_ascii_digit()) {
        return None;
    }
    let slot = blob::SIZES.iter().position(|v| *v == suffix)?;
    Some((id.parse().ok()?, slot))
}

fn element<'a>(parent: roxmltree::Node<'a, '_>, field: &str) -> Result<&'a str> {
    let mut nodes = parent.children().filter(|n| n.has_tag_name(field));
    let value = nodes.next().ok_or(BUSY)?;
    if nodes.next().is_some() || value.children().any(|n| !n.is_text()) {
        return Err(BUSY);
    }
    value.text().ok_or(BUSY)
}

type Visit<'a> = dyn FnMut(i64, usize, i64, &str) -> Result<()> + Send + 'a;

fn page(
    bytes: &[u8],
    root: &str,
    requested: &str,
    visit: &mut Visit<'_>,
) -> Result<Option<String>> {
    let text = std::str::from_utf8(bytes).map_err(|_| BUSY)?;
    let xml = roxmltree::Document::parse(text).map_err(|_| BUSY)?;
    let list = xml.root_element();
    if !list.has_tag_name("ListBucketResult")
        || element(list, "Prefix")? != requested
        || list.children().any(|n| n.has_tag_name("CommonPrefixes"))
    {
        return Err(BUSY);
    }
    let mut count = 0usize;
    for item in list.children().filter(|n| n.has_tag_name("Contents")) {
        count += 1;
        let key = element(item, "Key")?;
        if count > 1000 || !key.starts_with(requested) {
            return Err(BUSY);
        }
        let Some((id, slot)) = canonical(key.strip_prefix(root).ok_or(BUSY)?) else {
            continue;
        };
        let length = element(item, "Size")?.parse::<i64>().map_err(|_| BUSY)?;
        if length < 0 {
            return Err(BUSY);
        }
        visit(id, slot, length, element(item, "ETag")?)?;
    }
    if element(list, "KeyCount")?.parse::<usize>().ok() != Some(count) {
        return Err(BUSY);
    }
    match element(list, "IsTruncated")? {
        "true" if count > 0 => {
            let next = element(list, "NextContinuationToken")?;
            if next.len() > 4096 || next.is_empty() {
                return Err(BUSY);
            }
            Ok(Some(next.to_owned()))
        }
        "false"
            if !list
                .children()
                .any(|n| n.has_tag_name("NextContinuationToken")) =>
        {
            Ok(None)
        }
        _ => Err(BUSY),
    }
}

impl Bucket {
    async fn visit(&self, id: Option<i64>, visit: &mut Visit<'_>) -> Result<()> {
        let mut requested = self.preview_root.clone();
        if let Some(id) = id {
            if id <= 0 {
                return Err(BUSY);
            }
            requested.push_str(&format!("{id}_"));
        }
        let mut token: Option<String> = None;
        for _ in 0..250 {
            let _slot = self.transfers.acquire().await.map_err(|_| BUSY)?;
            let mut query = self.client.get(self.bucket_url.clone()).query(&[
                ("list-type", "2"),
                ("max-keys", "1000"),
                ("prefix", &requested),
            ]);
            if let Some(value) = token.as_deref() {
                query = query.query(&[("continuation-token", value)]);
            }
            let mut request = query.build().map_err(|_| BUSY)?;
            // SigV4 uses %20 rather than the form-encoded '+' for spaces.
            if let Some(encoded) = request
                .url()
                .query()
                .filter(|v| v.contains('+'))
                .map(|v| v.replace('+', "%20"))
            {
                request.url_mut().set_query(Some(&encoded));
            }
            let mut res = self.signed(request, SignableBody::Bytes(&[])).await?;
            if res.status() != StatusCode::OK {
                return Err(BUSY);
            }
            let mut xml = Vec::new();
            while let Some(chunk) = res.chunk().await.map_err(|_| BUSY)? {
                if xml.len() + chunk.len() > 2 * 1024 * 1024 {
                    return Err(BUSY);
                }
                xml.extend_from_slice(&chunk);
            }
            let next = page(&xml, &self.preview_root, &requested, visit)?;
            if next.is_none() {
                return Ok(());
            }
            if token == next {
                return Err(BUSY);
            }
            token = next;
        }
        Err(BUSY)
    }

    pub(in crate::drive) async fn preview_usage(&self, ids: &[i64]) -> Result<HashMap<i64, Usage>> {
        let mut result = HashMap::<i64, Usage>::new();
        if ids.is_empty() {
            return Ok(result);
        }
        let bound = if let [id] = ids { Some(*id) } else { None };
        let allowed: HashSet<_> = ids.iter().copied().collect();
        let mut include = |id, slot, bytes, _tag: &str| {
            if allowed.contains(&id) {
                result.entry(id).or_default().add(slot, bytes)?;
            }
            Ok(())
        };
        tokio::time::timeout(Duration::from_secs(8), self.visit(bound, &mut include))
            .await
            .map_err(|_| BUSY)??;
        Ok(result)
    }

    pub(in crate::drive) async fn clear_previews(&self, id: i64) -> Result<i64> {
        // Never issue a delete until a complete, unambiguous listing exists.
        // Build every path from a numeric ID and static sizes, never from XML.
        tokio::time::timeout(Duration::from_secs(4), async {
            let mut total = Usage::default();
            let mut files = Vec::new();
            self.visit(Some(id), &mut |owner, slot, size, tag| {
                if owner != id || !strong(tag) {
                    return Err(PURGE_FAILED);
                }
                total.add(slot, size)?;
                files.push((
                    slot,
                    header::HeaderValue::from_str(tag).map_err(|_| PURGE_FAILED)?,
                ));
                Ok(())
            })
            .await?;
            for (slot, tag) in files {
                let _permit = self.transfers.acquire().await.map_err(|_| BUSY)?;
                let url = self
                    .base
                    .join(&format!("previews/{id}_{}", blob::SIZES[slot]))
                    .map_err(|_| BUSY)?;
                let req = self
                    .client
                    .delete(url)
                    .header(header::IF_MATCH, tag)
                    .build()
                    .map_err(|_| BUSY)?;
                let response = self.signed(req, SignableBody::Bytes(&[])).await?;
                if !matches!(response.status(), StatusCode::OK | StatusCode::NO_CONTENT) {
                    return Err(PURGE_FAILED);
                }
            }
            Ok(total.bytes)
        })
        .await
        .map_err(|_| PURGE_FAILED)?
    }
}

pub(super) fn strong(tag: &str) -> bool {
    (3..=256).contains(&tag.len())
        && tag.starts_with('"')
        && tag.ends_with('"')
        && tag.as_bytes()[1..tag.len() - 1]
            .iter()
            .all(|c| c.is_ascii_graphic() && *c != b'"')
}

#[cfg(test)]
mod tests {
    use super::*;

    const BASE: &str = "files/previews/";
    const KEY: &str = "files/previews/7_";
    const REPLY: &str = r#"<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">
        <Prefix>files/previews/7_</Prefix><KeyCount>2</KeyCount>
        <Contents><Key>files/previews/7_sm</Key><Size>82</Size><ETag>&quot;ok&quot;</ETag></Contents>
        <Contents><Key>files/previews/7_xl.bak</Key><Size>9</Size><ETag>not-a-tag</ETag></Contents>
        <IsTruncated>true</IsTruncated><NextContinuationToken>q+a=</NextContinuationToken>
    </ListBucketResult>"#;

    #[test]
    fn signed_prefixes_keep_the_configured_root_and_exact_file_name() {
        assert_eq!(prefix("./files//"), BASE);
        assert_eq!(prefix("/a//./b/"), "/a/b/previews/");
        assert_eq!(prefix(""), "previews/");
        for key in [
            "07_sm", "+7_sm", "-7_sm", "0_sm", "7_sm.jpg", "7_xs", "../7_sm",
        ] {
            assert!(canonical(key).is_none());
        }
        let mut calls = Vec::new();
        let next = page(REPLY.as_bytes(), BASE, KEY, &mut |id, slot, bytes, tag| {
            assert!(strong(tag));
            calls.push((id, slot, bytes));
            Ok(())
        })
        .unwrap();
        assert_eq!(calls, [(7, 0, 82)]);
        assert_eq!(next.as_deref(), Some("q+a="));
    }

    #[test]
    fn ambiguous_replies_and_duplicate_sizes_cannot_authorize_removal() {
        for invalid in [
            REPLY.replace("7_sm", "70_sm"),
            REPLY.replace("7_sm", "../7_sm"),
            REPLY.replace("7_xl.bak", "7_sm"),
            REPLY.replace("82", "-2"),
            REPLY.replace("true", "false"),
            REPLY.replace("q+a=", ""),
            REPLY.replace("<KeyCount>2", "<KeyCount>4"),
            REPLY.replace("<Size>82", "<Size>100</Size><Size>82"),
            REPLY.replace("<Contents>", "<CommonPrefixes/><Contents>"),
        ] {
            let mut used = Usage::default();
            assert!(
                page(invalid.as_bytes(), BASE, KEY, &mut |_, slot, bytes, _| used
                    .add(slot, bytes))
                .is_err()
            );
        }
        for tag in ["", "*", "W/\"weak\"", "a", "\"a\",\"b\"", "\"line\nbreak\""] {
            assert!(!strong(tag));
        }
    }
}
