use std::sync::Mutex;

use percent_encoding::percent_decode_str;
use serde::Serialize;

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct Mailto {
    pub to: Vec<String>,
    pub cc: Vec<String>,
    pub bcc: Vec<String>,
    pub subject: String,
    pub body: String,
}

pub fn parse(link: &str) -> Option<Mailto> {
    let (scheme, rest) = link.split_once(':')?;
    if !scheme.eq_ignore_ascii_case("mailto") {
        return None;
    }
    let (path, query) = rest.split_once('?').unwrap_or((rest, ""));
    let mut mail = Mailto::default();
    add_addresses(&mut mail.to, &decode(path.trim_start_matches('/')));
    for field in query.split('&') {
        let (name, value) = field.split_once('=').unwrap_or((field, ""));
        let value = decode(value);
        match decode(name).to_ascii_lowercase().as_str() {
            "to" => add_addresses(&mut mail.to, &value),
            "cc" => add_addresses(&mut mail.cc, &value),
            "bcc" => add_addresses(&mut mail.bcc, &value),
            "subject" => mail.subject = single_line(&value),
            "body" => mail.body = plain_text(&value),
            _ => {}
        }
    }
    Some(mail)
}

fn decode(value: &str) -> String {
    percent_decode_str(value).decode_utf8_lossy().into_owned()
}

fn add_addresses(into: &mut Vec<String>, list: &str) {
    let mut quoted = false;
    let entries = list.split(|c| {
        if c == '"' {
            quoted = !quoted;
        }
        matches!(c, ',' | ';') && !quoted
    });
    for address in entries.filter_map(address_of) {
        if !into.iter().any(|held| held.eq_ignore_ascii_case(&address)) {
            into.push(address);
        }
    }
}

fn address_of(entry: &str) -> Option<String> {
    let entry = entry.trim();
    let address = match entry.rsplit_once('<') {
        Some((_, rest)) => rest.strip_suffix('>')?.trim(),
        None => entry,
    };
    let forbidden =
        |c: char| c.is_whitespace() || c.is_control() || matches!(c, '<' | '>' | '"' | ',' | ';');
    let (local, domain) = address.rsplit_once('@')?;
    let valid = !local.is_empty() && domain.contains('.') && !address.contains(forbidden);
    valid.then(|| address.to_string())
}

fn single_line(value: &str) -> String {
    value
        .replace(|c: char| c.is_control(), " ")
        .trim()
        .to_string()
}

fn plain_text(value: &str) -> String {
    value
        .replace("\r\n", "\n")
        .replace('\r', "\n")
        .replace(|c: char| c.is_control() && c != '\n' && c != '\t', "")
}

static WAITING: Mutex<Vec<Mailto>> = Mutex::new(Vec::new());

#[cfg(any(target_os = "macos", test))]
fn hold<'a>(links: impl IntoIterator<Item = &'a str>) -> bool {
    let Ok(mut waiting) = WAITING.lock() else {
        return false;
    };
    let before = waiting.len();
    waiting.extend(links.into_iter().filter_map(parse));
    waiting.len() > before
}

#[cfg(target_os = "macos")]
pub fn receive(app: &tauri::AppHandle, urls: &[url::Url]) {
    use tauri::Emitter;

    if hold(urls.iter().map(url::Url::as_str)) {
        let _ = app.emit("mailto-open", ());
        crate::show_main_window(app);
    }
}

#[tauri::command]
pub fn mailto_take() -> Vec<Mailto> {
    WAITING
        .lock()
        .map(|mut waiting| std::mem::take(&mut *waiting))
        .unwrap_or_default()
}

#[cfg(test)]
mod tests;
