use std::path::{Path, PathBuf};

/// Decodes a PTY chunk as UTF-8, keeping an incomplete trailing sequence in `carry`
/// so multi-byte characters split across reads aren't mangled.
pub fn decode_utf8(carry: &mut Vec<u8>, chunk: &[u8]) -> String {
    carry.extend_from_slice(chunk);
    let cut = match std::str::from_utf8(carry) {
        Err(e) if e.error_len().is_none() => e.valid_up_to(),
        _ => carry.len(),
    };
    let tail = carry.split_off(cut);
    let text = String::from_utf8_lossy(carry).into_owned();
    *carry = tail;
    text
}

/// Appends `text`, dropping the oldest output beyond `cap` bytes (on a char boundary).
pub fn push_capped(history: &mut String, text: &str, cap: usize) {
    history.push_str(text);
    if history.len() > cap {
        let mut cut = history.len() - cap;
        while !history.is_char_boundary(cut) {
            cut += 1;
        }
        history.drain(..cut);
    }
}

/// Newest-first distinct commands from a PSReadLine history file's lines, skipping
/// multi-line entries (backtick continuations) and the `cd -LiteralPath` MABO types itself.
pub fn recent_commands(text: &str, limit: usize) -> Vec<String> {
    let mut seen = std::collections::HashSet::new();
    text.lines()
        .rev()
        .map(str::trim)
        .filter(|l| !l.is_empty() && !l.ends_with('`') && !l.starts_with("cd -LiteralPath "))
        .filter(|l| seen.insert(l.to_string()))
        .take(limit)
        .map(String::from)
        .collect()
}

/// Strips up to two trailing `:N` suffixes (`file.rs:12:5`) without touching a drive colon.
fn strip_line_col(s: &str) -> &str {
    let mut s = s;
    for _ in 0..2 {
        match s.rfind(':') {
            Some(i) if i > 1 && i + 1 < s.len() && s[i + 1..].bytes().all(|b| b.is_ascii_digit()) => {
                s = &s[..i]
            }
            _ => break,
        }
    }
    s
}

/// Turns a token seen in terminal output into an existing path, relative to `cwd` if needed.
pub fn resolve_path(cwd: Option<&str>, raw: &str) -> Option<PathBuf> {
    let t = raw
        .trim_start_matches(|c: char| "\"'`([{<".contains(c))
        .trim_end_matches(|c: char| "\"'`)]}>,;.:".contains(c));
    let t = strip_line_col(t);
    if t.is_empty() {
        return None;
    }
    if let Some(rest) = t.strip_prefix('~').filter(|r| r.is_empty() || r.starts_with(['/', '\\'])) {
        let full = PathBuf::from(std::env::var_os("USERPROFILE")?).join(rest.trim_start_matches(['/', '\\']));
        return full.exists().then_some(full);
    }
    let p = Path::new(t);
    if p.is_absolute() {
        return p.exists().then(|| p.to_path_buf());
    }
    // Agents print paths relative to the project root, which may be above the shell's folder.
    // ponytail: nearest ancestor wins; may hit an unrelated same-named file higher up.
    Path::new(cwd?).ancestors().map(|d| d.join(p)).find(|f| f.exists())
}

/// Turns a local path into a file:// URL a browser accepts.
pub fn file_url(path: &str) -> String {
    let mut url = String::from("file:///");
    for c in path.chars() {
        match c {
            '\\' => url.push('/'),
            '%' | ' ' | '#' | '?' => url.push_str(&format!("%{:02X}", c as u32)),
            c => url.push(c),
        }
    }
    url
}

/// Pulls the executable out of a registry open command such as `"C:\b\brave.exe" --x "%1"`.
pub fn exe_from_command(cmd: &str) -> Option<String> {
    let cmd = cmd.trim();
    let exe = match cmd.strip_prefix('"') {
        Some(rest) => rest.split('"').next()?,
        None => cmd.split(' ').next()?,
    };
    (!exe.is_empty()).then(|| exe.to_string())
}

/// Extracts the value of `--cwd <dir>` from process arguments.
pub fn cwd_from_args(args: impl Iterator<Item = String>) -> Option<String> {
    let mut args = args.skip_while(|a| a != "--cwd");
    args.next()?;
    let dir = args.next()?;
    let dir = dir.trim_end_matches('"');
    match dir {
        "" => None,
        d if d.ends_with(':') => Some(format!("{d}\\")),
        d => Some(d.to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn utf8_split_across_chunks() {
        let bytes = "añ✓".as_bytes();
        let mut carry = Vec::new();
        let a = decode_utf8(&mut carry, &bytes[..2]); // 'a' + first byte of 'ñ'
        let b = decode_utf8(&mut carry, &bytes[2..]);
        assert_eq!(a, "a");
        assert_eq!(b, "ñ✓");
        assert!(carry.is_empty());
    }

    #[test]
    fn utf8_invalid_bytes_do_not_stall() {
        let mut carry = Vec::new();
        assert_eq!(decode_utf8(&mut carry, &[b'x', 0xff, b'y']), "x\u{fffd}y");
        assert!(carry.is_empty());
    }

    #[test]
    fn history_is_capped_on_char_boundary() {
        let mut h = String::from("a");
        push_capped(&mut h, "ñb", 2); // 4 bytes; cutting 2 would split the ñ
        assert_eq!(h, "b");
        let mut h = String::new();
        push_capped(&mut h, "xy", 4);
        assert_eq!(h, "xy");
    }

    #[test]
    fn recent_commands_newest_first_distinct() {
        let text = "git status\nls\ncd -LiteralPath 'C:\\x'\nfoo `\ngit status\n\nclaude\n";
        assert_eq!(recent_commands(text, 10), ["claude", "git status", "ls"]);
        assert_eq!(recent_commands(text, 1), ["claude"]);
    }

    #[test]
    fn cwd_argument() {
        let args = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>().into_iter();
        assert_eq!(cwd_from_args(args(&["mabo.exe", "--cwd", "C:\\x y"])), Some("C:\\x y".into()));
        // Explorer's "%V" on a drive root ("C:\") arrives as `C:"`: the backslash escaped the quote.
        assert_eq!(cwd_from_args(args(&["mabo.exe", "--cwd", "C:\""])), Some("C:\\".into()));
        assert_eq!(cwd_from_args(args(&["mabo.exe"])), None);
        assert_eq!(cwd_from_args(args(&["mabo.exe", "--cwd"])), None);
    }

    #[test]
    fn urls_and_registry_commands() {
        assert_eq!(file_url("C:\\a b\\x#1.pdf"), "file:///C:/a%20b/x%231.pdf");
        assert_eq!(exe_from_command("\"C:\\B\\brave.exe\" --single-argument %1").as_deref(), Some("C:\\B\\brave.exe"));
        assert_eq!(exe_from_command("C:\\x.exe %1").as_deref(), Some("C:\\x.exe"));
        assert_eq!(exe_from_command("  "), None);
    }

    #[test]
    fn line_col_stripping() {
        assert_eq!(strip_line_col("src/main.rs:12:5"), "src/main.rs");
        assert_eq!(strip_line_col("src/main.rs:12"), "src/main.rs");
        assert_eq!(strip_line_col("C:\\x\\y.rs"), "C:\\x\\y.rs");
        assert_eq!(strip_line_col("C:"), "C:");
    }

    #[test]
    fn resolves_relative_and_absolute() {
        let dir = std::env::temp_dir().join("mabo-test");
        std::fs::create_dir_all(dir.join("sub")).unwrap();
        std::fs::write(dir.join("sub").join("f.txt"), "x").unwrap();
        let cwd = dir.to_str();
        assert_eq!(resolve_path(cwd, "sub/f.txt:3:1"), Some(dir.join("sub/f.txt")));
        assert_eq!(resolve_path(cwd, "(sub/f.txt)."), Some(dir.join("sub/f.txt")));
        let abs = dir.join("sub").join("f.txt");
        assert_eq!(resolve_path(None, abs.to_str().unwrap()), Some(abs.clone()));
        assert_eq!(resolve_path(cwd, "nope.txt"), None);
        assert_eq!(resolve_path(None, "sub/f.txt"), None);
        // Relative to an ancestor of the shell's folder (agent printed a project-root path).
        assert_eq!(resolve_path(dir.join("sub").to_str(), "sub/f.txt"), Some(dir.join("sub/f.txt")));
        assert!(resolve_path(None, "~").is_some());
    }
}
