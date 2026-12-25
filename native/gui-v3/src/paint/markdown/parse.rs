// SPDX-License-Identifier: GPL-3.0-or-later
//! Markdown is parsed once into displayed text plus styled byte ranges.
//! Selection, table cells, code copies and formula hit tests share this text.
use pulldown_cmark::{Alignment, CodeBlockKind, Event, LinkType, Options, Parser, Tag, TagEnd};
use std::{borrow::Cow, ops::Range, rc::Rc};

#[derive(Clone, Default, Debug, PartialEq, Eq)]
pub(super) struct Style {
    pub bold: bool,
    pub italic: bool,
    pub strike: bool,
    pub script: i8,
    pub link: Option<Rc<str>>,
    pub image: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Kind { Text, Code, Math, Display, Break, Image }

#[derive(Clone, Debug)]
pub(super) struct Span {
    pub bytes: Range<usize>,
    pub style: Style,
    pub kind: Kind,
}
pub(super) type Spans = Vec<Span>;

#[derive(Debug)]
pub(super) enum Content {
    Text(u8, Spans),
    Code(String, Range<usize>),
    Rule,
    Table(Vec<Alignment>, Vec<Vec<Spans>>),
}

#[derive(Debug)]
pub(super) struct Block {
    pub quote: i32,
    pub indent: i32,
    pub marker: Option<Range<usize>>,
    pub content: Content,
}

#[derive(Default, Debug)]
pub(super) struct Document {
    pub text: String,
    pub blocks: Vec<Block>,
}

fn options() -> Options {
    Options::ENABLE_TABLES | Options::ENABLE_MATH | Options::ENABLE_FOOTNOTES
        | Options::ENABLE_STRIKETHROUGH | Options::ENABLE_TASKLISTS | Options::ENABLE_GFM
        | Options::ENABLE_DEFINITION_LIST | Options::ENABLE_SUPERSCRIPT | Options::ENABLE_SUBSCRIPT
}

// Normalize common TeX delimiters (`\(...\)`, `\[...\]`, and raw `\begin{...}...\end{...}`
// math environments) without changing code examples, dollar-delimited expressions, HTML, or
// escaped backslashes.
fn delimited(input: &str) -> Cow<'_, str> {
    if !input.contains(r"\(") && !input.contains(r"\[") && !input.contains(r"\begin{") {
        return Cow::Borrowed(input);
    }
    let mut protected = Parser::new_ext(input, options()).into_offset_iter().filter_map(|(ev, span)| {
        matches!(ev, Event::Code(_) | Event::Start(Tag::CodeBlock(_)) | Event::Html(_)
            | Event::InlineHtml(_) | Event::InlineMath(_) | Event::DisplayMath(_)).then_some(span)
    }).peekable();
    let mut out = String::with_capacity(input.len() + 16);
    let mut cursor = 0;
    let mut start = 0;
    while let Some(offset) = input[cursor..].find('\\') {
        let pos = cursor + offset;
        cursor = pos + 1;
        while protected.peek().is_some_and(|r| r.end <= pos) { protected.next(); }
        if let Some(r) = protected.peek() && r.start <= pos {
            cursor = r.end;
            continue;
        }
        if input[pos..].starts_with(r"\begin{") {
            let after_open = pos + r"\begin{".len();
            if let Some(brace_end) = input[after_open..].find('}') {
                let env_name = &input[after_open..after_open + brace_end];
                if matches!(
                    env_name,
                    "equation"
                        | "equation*"
                        | "align"
                        | "align*"
                        | "aligned"
                        | "gather"
                        | "gather*"
                        | "cases"
                        | "pmatrix"
                        | "bmatrix"
                        | "vmatrix"
                        | "matrix"
                ) {
                    let close_tag = format!(r"\end{{{env_name}}}");
                    let limit = protected.peek().map_or(input.len(), |r| r.start).max(pos);
                    if let Some(rel_end) = input[pos..limit].find(&close_tag) {
                        let block_end = pos + rel_end + close_tag.len();
                        let expr = input[pos..block_end].trim();
                        out.push_str(&input[start..pos]);
                        out.push_str("$$");
                        out.push_str(expr);
                        out.push_str("$$");
                        cursor = block_end;
                        start = cursor;
                        continue;
                    }
                }
            }
        }
        let (close, math) = match input.as_bytes().get(cursor) {
            Some(b'\\') => { cursor += 1; continue; }
            Some(b'(') => (r"\)", "$"),
            Some(b'[') => (r"\]", "$$"),
            _ => continue,
        };
        cursor += 1;
        let end = protected.peek().map_or(input.len(), |r| r.start).max(cursor);
        if let Some(len) = input[cursor..end].find(close) {
            let expr = input[cursor..cursor + len].trim();
            if expr.is_empty() { continue; }
            out.push_str(&input[start..pos]);
            out.push_str(math);
            out.push_str(expr);
            out.push_str(math);
            cursor += len + 2;
            start = cursor;
        }
    }
    if start == 0 { return Cow::Borrowed(input); }
    out.push_str(&input[start..]);
    Cow::Owned(out)
}

pub(super) fn safe_link(input: &str) -> Option<Rc<str>> {
    if input.len() > 8192 || input.chars().any(char::is_control) { return None; }
    let url = url::Url::parse(input).ok()?;
    matches!(url.scheme(), "https" | "http" | "mailto").then(|| Rc::from(url.as_str()))
}

#[derive(Default)]
struct Builder {
    doc: Document,
    style: Style,
    styles: Vec<Style>,
    lists: Vec<Option<u64>>,
    quote: i32,
    heading: u8,
    marker: Option<Range<usize>>,
    spans: Spans,
    table: Option<(Vec<Alignment>, Vec<Vec<Spans>>)>,
    code: Option<(String, usize)>,
    image: Option<(usize, Option<Rc<str>>)>,
}
impl Builder {
    fn append(&mut self, text: &str) -> Range<usize> {
        let start = self.doc.text.len();
        self.doc.text.push_str(text);
        start..self.doc.text.len()
    }
    fn span(&mut self, text: &str, kind: Kind) {
        if text.is_empty() { return; }
        let bytes = self.append(text);
        if self.code.is_some() || self.image.is_some() { return; }
        if kind == Kind::Text && let Some(prev) = self.spans.last_mut()
            && prev.kind == kind && prev.style == self.style && prev.bytes.end == bytes.start {
            prev.bytes.end = bytes.end;
        } else {
            self.spans.push(Span { bytes, style: self.style.clone(), kind });
        }
    }
    fn marker(&mut self, label: &str) {
        self.marker = Some(self.append(label));
        self.doc.text.push(' ');
    }
    fn block(&mut self, content: Content) {
        self.doc.blocks.push(Block {
            quote: self.quote.min(6),
            indent: self.lists.len().min(12) as i32,
            marker: self.marker.take(),
            content,
        });
        self.doc.text.push('\n');
    }
    fn flush(&mut self) {
        if self.table.is_some() || self.code.is_some() || self.spans.is_empty() { return; }
        let spans = std::mem::take(&mut self.spans);
        self.block(Content::Text(self.heading, spans));
    }
    fn start(&mut self, tag: Tag<'_>) {
        self.styles.push(self.style.clone());
        match tag {
            Tag::Heading { level, .. } => { self.flush(); self.heading = level as u8; }
            Tag::BlockQuote(kind) => {
                self.flush();
                self.quote += 1;
                if let Some(kind) = kind {
                    self.span(&format!("{kind:?}"), Kind::Text);
                    self.flush();
                }
            }
            Tag::List(start) => { self.flush(); self.lists.push(start); }
            Tag::Item => {
                self.flush();
                let label = if let Some(Some(n)) = self.lists.last_mut() {
                    let label = format!("{n}.");
                    *n = n.saturating_add(1);
                    label
                } else {
                    match self.lists.len() { 1 => "•", 2 => "◦", _ => "▪" }.to_owned()
                };
                self.marker(&label);
            }
            Tag::FootnoteDefinition(label) => { self.flush(); self.marker(&format!("[{label}]")); }
            Tag::DefinitionListTitle => { self.flush(); self.style.bold = true; }
            Tag::DefinitionListDefinition => { self.flush(); self.marker("–"); }
            Tag::CodeBlock(kind) => {
                self.flush();
                let lang = match kind {
                    CodeBlockKind::Indented => String::new(),
                    CodeBlockKind::Fenced(info) => info.split_whitespace().next().unwrap_or("").to_owned(),
                };
                self.code = Some((lang, self.doc.text.len()));
            }
            Tag::Table(cols) => { self.flush(); self.table = Some((cols, Vec::new())); }
            Tag::TableHead | Tag::TableRow => {
                if let Some((_, rows)) = &mut self.table {
                    if !rows.is_empty() { self.doc.text.push('\n'); }
                    rows.push(Vec::new());
                }
            }
            Tag::TableCell => {
                if self.table.as_ref().and_then(|(_,rows)| rows.last()).is_some_and(|row| !row.is_empty()) {
                    self.doc.text.push('\t');
                }
            }
            Tag::Strong => self.style.bold = true,
            Tag::Emphasis => self.style.italic = true,
            Tag::Strikethrough => self.style.strike = true,
            Tag::Subscript => self.style.script = 1,
            Tag::Superscript => self.style.script = -1,
            Tag::Link { dest_url, link_type, .. } => {
                self.style.link = if link_type == LinkType::Email { safe_link(&format!("mailto:{dest_url}")) }
                    else { safe_link(&dest_url) };
            }
            Tag::Image { dest_url, .. } => {
                self.style.image = true;
                let url = if dest_url.starts_with("data:image/") && dest_url.len() <= 4 * 1024 * 1024 {
                    Some(Rc::from(dest_url.as_ref()))
                } else { safe_link(&dest_url) };
                self.image = Some((self.doc.text.len(), url));
            }
            _ => {}
        }
    }
    fn end(&mut self, tag: TagEnd) {
        match tag {
            TagEnd::Heading(_) => { self.flush(); self.heading = 0; }
            TagEnd::Paragraph | TagEnd::Item | TagEnd::FootnoteDefinition
                | TagEnd::DefinitionListTitle | TagEnd::DefinitionListDefinition | TagEnd::HtmlBlock => self.flush(),
            TagEnd::List(_) => { self.flush(); self.lists.pop(); }
            TagEnd::BlockQuote(_) => { self.flush(); self.quote -= 1; }
            TagEnd::CodeBlock => {
                if let Some((lang, start)) = self.code.take() {
                    if self.doc.text.len() > start && self.doc.text.ends_with('\n') { self.doc.text.pop(); }
                    self.block(Content::Code(lang, start..self.doc.text.len()));
                }
            }
            TagEnd::TableCell => {
                if let Some(row) = self.table.as_mut().and_then(|(_,rows)| rows.last_mut()) {
                    row.push(std::mem::take(&mut self.spans));
                }
            }
            TagEnd::Table => {
                if let Some((cols,rows)) = self.table.take() { self.block(Content::Table(cols,rows)); }
            }
            TagEnd::Image => {
                if let Some((start,link)) = self.image.take() {
                    if self.doc.text.len() == start { self.doc.text.push('▧'); }
                    self.spans.push(Span { bytes:start..self.doc.text.len(), style:Style { link, ..self.style.clone() }, kind:Kind::Image });
                }
            }
            _ => {}
        }
        self.style = self.styles.pop().unwrap_or_default();
    }

    fn text(&mut self, text: &str) {
        if self.style.link.is_some() || self.code.is_some() || self.image.is_some() || !text.contains("://") {
            self.span(text, Kind::Text);
            return;
        }
        let mut start = 0;
        for (pos, _) in text.match_indices("http") {
            if pos < start || !(text[pos..].starts_with("https://") || text[pos..].starts_with("http://")) { continue; }
            let url = text[pos..].split(|c:char| c.is_whitespace() || "「」【】<>\"'，；。！？".contains(c))
                .next().unwrap_or("").trim_end_matches(['.',',',';',':','!','?']);
            let url = if url.ends_with(')') && url.matches(')').count() > url.matches('(').count() {
                url.trim_end_matches(')')
            } else { url };
            if let Some(link) = safe_link(url) {
                self.span(&text[start..pos], Kind::Text);
                self.style.link = Some(link);
                self.span(url, Kind::Text);
                self.style.link = None;
                start = pos + url.len();
            }
        }
        self.span(&text[start..], Kind::Text);
    }
}

pub(super) fn parse(input: &str) -> Document {
    let text = delimited(input);
    let mut doc = Builder::default();
    for event in Parser::new_ext(&text, options()) {
        match event {
            Event::Start(tag) => doc.start(tag),
            Event::End(tag) => doc.end(tag),
            Event::Text(t) => doc.text(&t),
            Event::Code(t) => doc.span(&t, Kind::Code),
            Event::InlineMath(t) => doc.span(&format!("${t}$"), Kind::Math),
            Event::DisplayMath(t) => doc.span(&format!("$${t}$$"), Kind::Display),
            Event::HardBreak | Event::SoftBreak => doc.span("\n", Kind::Break),
            Event::Html(t) | Event::InlineHtml(t) => {
                if matches!(t.trim().to_ascii_lowercase().as_str(), "<br>" | "<br/>" | "<br />") {
                    doc.span("\n", Kind::Break);
                } else { doc.span(&t, Kind::Text); }
            }
            Event::FootnoteReference(t) => {
                let old = doc.style.script;
                doc.style.script = -1;
                doc.span(&format!("[{t}]"), Kind::Text);
                doc.style.script = old;
            }
            Event::Rule => { doc.flush(); doc.block(Content::Rule); }
            Event::TaskListMarker(checked) => {
                if let Some(old) = doc.marker.take() { doc.doc.text.truncate(old.start); }
                doc.marker(if checked { "☑" } else { "☐" });
            }
        }
    }
    doc.flush();
    if doc.doc.text.ends_with('\n') { doc.doc.text.pop(); }
    doc.doc
}
