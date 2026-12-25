// SPDX-License-Identifier: GPL-3.0-or-later
//! Syntax tokenization shared by the Code editor and fenced Markdown examples.
use super::Ink;
use std::{ops::Range, sync::OnceLock};
use syntect::{easy::HighlightLines, highlighting::ThemeSet, parsing::SyntaxSet};

pub struct Token {
    pub bytes: Range<usize>,
    pub ink: Ink,
}

pub fn language(lang:&str) -> &str {
    match lang {
        "ts"|"tsx"|"jsx"|"typescript"|"javascript"|"mjs"|"cjs" => "js",
        "bash"|"shell"|"zsh"|"fish"|"pwsh"|"ps1"|"powershell" => "sh",
        "rust" => "rs",
        "py3"|"python3"|"python" => "py",
        "csharp" => "cs",
        "c++" => "cpp",
        "yml" => "yaml",
        "htm"|"vue"|"svelte"|"xml" => "html",
        "toml" => "ini",
        "md" => "markdown",
        other => other,
    }
}

pub fn tokens(s:&str,lang:&str,dark:bool) -> Vec<Token> {
    if lang.is_empty()||matches!(lang,"txt"|"plaintext"|"text"|"code")||s.is_empty(){return vec![];}
    static SET: OnceLock<SyntaxSet> = OnceLock::new();
    static THEMES: OnceLock<ThemeSet> = OnceLock::new();
    let set=SET.get_or_init(SyntaxSet::load_defaults_newlines);
    let name=lang.to_lowercase();
    let token=language(&name);
    let Some(syntax)=set.find_syntax_by_token(token).or_else(||set.find_syntax_by_extension(token)) else{return vec![]};
    let themes=THEMES.get_or_init(ThemeSet::load_defaults);
    let Some(theme)=themes.themes.get(if dark{"base16-ocean.dark"}else{"InspiredGitHub"}) else{return vec![]};
    let mut highlighter=HighlightLines::new(syntax,theme);
    let mut out:Vec<Token>=Vec::new();
    let mut offset=0;
    for line in s.split_inclusive('\n') {
        if line.len()<8192 && let Ok(pieces)=highlighter.highlight_line(line,set) {
            let mut pos=offset;
            for (style,text) in pieces {
                let color=style.foreground;
                let ink=(color.r as u32)<<16 | (color.g as u32)<<8 | color.b as u32;
                if let Some(t)=out.last_mut().filter(|t|t.ink==ink && t.bytes.end==pos){
                    t.bytes.end+=text.len();
                }else{
                    out.push(Token{bytes:pos..pos+text.len(),ink});
                }
                pos+=text.len();
            }
        }
        offset+=line.len();
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn language_tokens_keep_utf8_byte_boundaries() {
        for lang in ["js","rs","py","typescript","cpp","json"] {
            let text="let value = 23; // 界\n\"😄\"";
            let runs=tokens(text,lang,false);
            assert!(runs.len()>1,"{lang}");
            assert_eq!(runs.iter().map(|t| &text[t.bytes.clone()]).collect::<String>(),text);
        }
    }
}
