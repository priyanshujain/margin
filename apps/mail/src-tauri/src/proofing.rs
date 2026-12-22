use margin_proof::{GrammarIssue, SpellIssue};

#[tauri::command(async)]
pub fn spell_check(text: String) -> Vec<SpellIssue> {
    margin_proof::spell::check(&text)
}

#[tauri::command(async)]
pub fn spell_learn(word: String) {
    margin_proof::spell::learn(&word);
}

#[tauri::command(async)]
pub fn spell_unlearn(word: String) {
    margin_proof::spell::unlearn(&word);
}

#[tauri::command]
pub fn spell_available() -> bool {
    margin_proof::spell::available()
}

#[tauri::command(async)]
pub fn grammar_check(text: String) -> Result<Vec<GrammarIssue>, String> {
    margin_proof::grammar::check(&text)
}

#[tauri::command]
pub fn grammar_available() -> bool {
    margin_proof::grammar::available()
}
