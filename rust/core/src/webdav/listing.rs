//! Reading a `207 Multi-Status` answer (RFC 4918 §9.1, §13).

use percent_encoding::{AsciiSet, NON_ALPHANUMERIC, percent_decode_str, percent_encode};
use quick_xml::NsReader;
use quick_xml::events::Event;
use quick_xml::name::{Namespace, ResolveResult};
use reqwest::Url;

use crate::subsonic::Error;

/// Longest path below the folder that is taken, encoded.
const MAX_PATH: usize = 4096;
const MAX_DEPTH: usize = 32;
/// Everything but the unreserved characters is encoded, so that one file has one path.
const SEGMENT: &AsciiSet = &NON_ALPHANUMERIC.remove(b'-').remove(b'.').remove(b'_').remove(b'~');
const BAD: Error = Error::NotWebdav("its answer cannot be read");

/// A file or folder, directly inside the one asked for.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Entry {
    /// Below the typed address, percent-encoded one way whatever the server sent.
    pub path: String,
    /// The last part of the path, readable.
    pub name: String,
    pub dir: bool,
    pub size: Option<u64>,
    /// The ETag, else the date: whether a file has changed.
    pub stamp: String,
}

#[derive(Default)]
struct Raw {
    href: String,
    dir: bool,
    size: String,
    etag: String,
    modified: String,
}

#[derive(Default)]
struct Props {
    status: String,
    dir: bool,
    size: String,
    etag: String,
    modified: String,
}

/// The properties of every response. A document type, and with it any entity of
/// its own, is refused.
fn responses(xml: &str) -> Result<Vec<Raw>, Error> {
    let mut reader = NsReader::from_str(xml);
    let mut open: Vec<String> = Vec::new();
    let (mut out, mut raw, mut props, mut text) = (Vec::new(), Raw::default(), Props::default(), String::new());
    let mut root = false;
    loop {
        let (ns, event) = reader.read_resolved_event().map_err(|_| BAD)?;
        // names from other namespaces count for nothing
        let dav = matches!(ns, ResolveResult::Bound(Namespace("DAV:")) | ResolveResult::Unbound);
        let (name, closes) = match event {
            Event::Start(e) => (Some(if dav { e.local_name().as_ref().to_string() } else { String::new() }), false),
            Event::Empty(e) => (Some(if dav { e.local_name().as_ref().to_string() } else { String::new() }), true),
            Event::End(_) => (None, true),
            Event::Text(t) => {
                text.push_str(&t);
                continue;
            }
            Event::CData(t) => {
                text.push_str(&t);
                continue;
            }
            Event::GeneralRef(r) => {
                match r.resolve_char_ref().map_err(|_| BAD)? {
                    Some(c) => text.push(c),
                    None => text.push_str(quick_xml::escape::resolve_predefined_entity(&r).ok_or(BAD)?),
                }
                continue;
            }
            Event::DocType(_) => return Err(BAD),
            Event::Eof => break,
            _ => continue,
        };
        if let Some(name) = name {
            if open.is_empty() {
                if name != "multistatus" {
                    return Err(BAD);
                }
                root = true;
            }
            if open.len() >= MAX_DEPTH {
                return Err(BAD);
            }
            open.push(name);
            text.clear();
        }
        if !closes {
            continue;
        }
        let ended = open.pop().ok_or(BAD)?;
        let parent = open.last().map_or("", String::as_str);
        let value = text.trim();
        match (parent, ended.as_str()) {
            ("response", "href") => raw.href = value.to_string(),
            ("resourcetype", "collection") => props.dir = true,
            ("prop", "getcontentlength") => props.size = value.to_string(),
            ("prop", "getetag") => props.etag = value.to_string(),
            ("prop", "getlastmodified") => props.modified = value.to_string(),
            ("propstat", "status") => props.status = value.to_string(),
            (_, "propstat") => {
                let found = std::mem::take(&mut props);
                // what was not found comes in a propstat of its own
                if found.status.is_empty() || found.status.split_whitespace().nth(1) == Some("200") {
                    raw.dir |= found.dir;
                    for (to, from) in [(&mut raw.size, found.size), (&mut raw.etag, found.etag), (&mut raw.modified, found.modified)] {
                        if !from.is_empty() {
                            *to = from;
                        }
                    }
                }
            }
            (_, "response") => out.push(std::mem::take(&mut raw)),
            _ => {}
        }
        text.clear();
    }
    if !root || !open.is_empty() {
        return Err(BAD);
    }
    Ok(out)
}

/// The decoded parts of a path, without empty ones.
fn parts(path: &str) -> Vec<Vec<u8>> {
    path.split('/').filter(|p| !p.is_empty()).map(|p| percent_decode_str(p).collect()).collect()
}

/// A path from readable or encoded parts, the one way it is kept.
fn encoded(parts: &[Vec<u8>]) -> String {
    let parts: Vec<String> = parts.iter().map(|p| percent_encode(p, SEGMENT).to_string()).collect();
    parts.join("/")
}

/// The readable parts of a kept path.
pub fn readable(path: &str) -> Vec<String> {
    parts(path).iter().map(|p| String::from_utf8_lossy(p).into_owned()).collect()
}

/// What the answer lists inside `folder`, which is below `base`.
pub(super) fn entries(xml: &str, base: &Url, folder: &str) -> Result<Vec<Entry>, Error> {
    let found = responses(xml)?;
    let mut inside = parts(base.path());
    inside.extend(parts(folder));
    let below = parts(base.path()).len();
    let listed = !found.is_empty();
    let mut ours = false;
    let mut out = Vec::new();
    for raw in found {
        // Only the path counts: a server behind a proxy may name another host.
        let Ok(url) = base.join(&raw.href) else { continue };
        let at = parts(url.path());
        if !at.starts_with(&inside) {
            continue;
        }
        ours = true;
        // itself, or deeper than asked
        if at.len() != inside.len() + 1 {
            continue;
        }
        let last = &at[inside.len()];
        if last == b"." || last == b".." || last.contains(&b'/') || last.contains(&0) {
            continue;
        }
        let path = encoded(&at[below..]);
        if path.len() > MAX_PATH {
            continue;
        }
        out.push(Entry {
            path,
            name: String::from_utf8_lossy(last).into_owned(),
            dir: raw.dir,
            size: raw.size.parse().ok(),
            stamp: if raw.etag.is_empty() { raw.modified } else { raw.etag },
        });
    }
    // Taken for empty, every song would be marked missing.
    if listed && !ours {
        return Err(Error::NotWebdav("it lists paths outside the address"));
    }
    Ok(out)
}
