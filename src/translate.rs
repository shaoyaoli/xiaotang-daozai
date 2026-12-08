//! 翻译：DeepSeek OpenAI 兼容流式接口，日/英/韩/中互译。
//!
//! 一次只保留一个在途请求，新请求会顶掉旧的。API Key 存在 Windows 凭据管理器，
//! 其余偏好（目标语言、模型）写 `%APPDATA%\Daozai\translate.json`，历史单独存文件。
use std::io::{BufRead, BufReader};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde_json::{json, Value};

const DEFAULT_BASE: &str = "https://api.deepseek.com";
const DEFAULT_MODEL: &str = "deepseek-chat";
const HISTORY_MAX: usize = 20;
const DEADLINE: Duration = Duration::from_secs(60);

#[derive(Clone, Default)]
pub struct Snap {
    pub busy: bool,
    pub source: String,
    pub text: String,
    pub error: Option<String>,
}

#[derive(Clone, Default, serde::Serialize, serde::Deserialize)]
pub struct Hist {
    pub source: String,
    pub text: String,
    pub at: i64,
}

#[derive(Clone, Default, serde::Serialize, serde::Deserialize)]
struct Prefs {
    #[serde(default)]
    target: String,
    #[serde(default)]
    model: String,
}

#[derive(Clone)]
pub struct Translate {
    inner: Arc<Mutex<Snap>>,
    history: Arc<Mutex<Vec<Hist>>>,
    prefs: Arc<Mutex<Prefs>>,
    seq: Arc<AtomicU64>,
}

impl Translate {
    pub fn shared() -> Self {
        static SHARED: OnceLock<Translate> = OnceLock::new();
        SHARED.get_or_init(Translate::load).clone()
    }

    fn load() -> Self {
        let prefs = std::fs::read_to_string(prefs_path())
            .ok()
            .and_then(|text| serde_json::from_str::<Prefs>(&text).ok())
            .unwrap_or_default();
        let history = std::fs::read_to_string(history_path())
            .ok()
            .and_then(|text| serde_json::from_str::<Vec<Hist>>(&text).ok())
            .unwrap_or_default();
        Self {
            inner: Arc::new(Mutex::new(Snap::default())),
            history: Arc::new(Mutex::new(history)),
            prefs: Arc::new(Mutex::new(prefs)),
            seq: Arc::new(AtomicU64::new(0)),
        }
    }

    pub fn snapshot(&self) -> Snap {
        self.inner.lock().map(|snap| snap.clone()).unwrap_or_default()
    }

    pub fn history(&self) -> Vec<Hist> {
        self.history.lock().map(|list| list.clone()).unwrap_or_default()
    }

    pub fn clear_history(&self) {
        if let Ok(mut list) = self.history.lock() {
            list.clear();
        }
        let _ = std::fs::remove_file(history_path());
    }

    /// 目标语言：zh / en / ja / ko。
    pub fn target(&self) -> String {
        self.prefs.lock().ok().map(|p| p.target.clone()).filter(|v| !v.is_empty()).unwrap_or_else(|| "zh".into())
    }

    pub fn set_target(&self, value: &str) {
        if let Ok(mut prefs) = self.prefs.lock() {
            prefs.target = value.to_owned();
            save_prefs(&prefs);
        }
    }

    pub fn model(&self) -> String {
        self.prefs.lock().ok().map(|p| p.model.clone()).filter(|v| !v.is_empty()).unwrap_or_else(|| DEFAULT_MODEL.into())
    }

    pub fn set_model(&self, value: &str) {
        if let Ok(mut prefs) = self.prefs.lock() {
            prefs.model = value.trim().to_owned();
            save_prefs(&prefs);
        }
    }

    pub fn has_key(&self) -> bool {
        api_key().is_ok()
    }

    pub fn stop(&self) {
        self.seq.fetch_add(1, Ordering::SeqCst);
        if let Ok(mut snap) = self.inner.lock() {
            snap.busy = false;
        }
    }

    /// 取剪贴板里的文字直接翻译。
    pub fn translate_clipboard(&self) -> Result<(), String> {
        let text = clipboard_text().ok_or_else(|| "剪贴板里没有文字".to_string())?;
        if text.trim().is_empty() {
            return Err("剪贴板里没有文字".into());
        }
        self.translate(text.trim());
        Ok(())
    }

    pub fn translate(&self, text: &str) {
        let text = text.trim().to_owned();
        if text.is_empty() {
            return;
        }
        let token = self.seq.fetch_add(1, Ordering::SeqCst) + 1;
        if let Ok(mut snap) = self.inner.lock() {
            snap.busy = true;
            snap.source = text.clone();
            snap.text.clear();
            snap.error = None;
        }
        let inner = self.inner.clone();
        let history = self.history.clone();
        let seq = self.seq.clone();
        let target = self.target();
        let model = self.model();
        std::thread::spawn(move || {
            let alive = || seq.load(Ordering::SeqCst) == token;
            let fail = |message: String| {
                if !alive() {
                    return;
                }
                if let Ok(mut snap) = inner.lock() {
                    snap.busy = false;
                    snap.error = Some(message);
                }
            };
            let key = match api_key() {
                Ok(key) => key,
                Err(error) => return fail(error),
            };
            match stream(&key, &model, &target, &text, &inner, &alive) {
                Ok(Some(out)) => {
                    if let Ok(mut snap) = inner.lock() {
                        snap.busy = false;
                        snap.text = out.clone();
                    }
                    push_history(&history, &text, &out);
                }
                Ok(None) => {}
                Err(error) => fail(error),
            }
        });
    }
}

/// 字幕这类短句用非流式：一次拿到整句，开销比 SSE 小。
pub fn translate_blocking(text: &str, target: &str, model: &str) -> Result<String, String> {
    let text = text.trim();
    if text.is_empty() {
        return Ok(String::new());
    }
    let key = api_key()?;
    let payload = json!({
        "model": model,
        "messages": [
            {"role": "system", "content": prompt(target)},
            {"role": "user", "content": text}
        ],
        "temperature": 0.7,
        "max_tokens": (text.chars().count() as i64 * 3 + 200).min(1200).max(128),
        "stream": false
    });
    let response = agent()
        .post(&format!("{DEFAULT_BASE}/chat/completions"))
        .set("Authorization", &format!("Bearer {key}"))
        .set("Content-Type", "application/json")
        .timeout(DEADLINE)
        .send_string(&payload.to_string())
        .map_err(|error| friendly(error))?;
    let body = response.into_string().map_err(|_| "读取译文失败".to_string())?;
    let value = serde_json::from_str::<Value>(&body).map_err(|_| "译文格式无效".to_string())?;
    let out = value["choices"][0]["message"]["content"].as_str().unwrap_or_default().trim().to_owned();
    if out.is_empty() {
        return Err("DeepSeek 没有返回译文".into());
    }
    Ok(out)
}

fn agent() -> ureq::Agent {
    let mut builder = ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(8))
        .timeout_read(Duration::from_secs(20))
        .timeout_write(Duration::from_secs(20));
    // 跟着系统代理走：梯子开着时也能连上 api.deepseek.com。
    let proxy = ["HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy", "HTTP_PROXY", "http_proxy"]
        .iter()
        .find_map(|key| std::env::var(key).ok().filter(|value| !value.is_empty()))
        .or_else(crate::quota::system_proxy);
    if let Some(proxy) = proxy.and_then(|value| ureq::Proxy::new(&value).ok()) {
        builder = builder.proxy(proxy);
    }
    builder.build()
}

fn stream(
    key: &str,
    model: &str,
    target: &str,
    text: &str,
    inner: &Arc<Mutex<Snap>>,
    alive: &dyn Fn() -> bool,
) -> Result<Option<String>, String> {
    let payload = json!({
        "model": model,
        "messages": [
            {"role": "system", "content": prompt(target)},
            {"role": "user", "content": text}
        ],
        "temperature": 1.0,
        "max_tokens": (text.chars().count() as i64 * 3 + 300).min(4000).max(256),
        "stream": true
    });
    let agent = agent();
    let response = agent
        .post(&format!("{DEFAULT_BASE}/chat/completions"))
        .set("Authorization", &format!("Bearer {key}"))
        .set("Content-Type", "application/json")
        .set("Accept", "text/event-stream")
        .send_string(&payload.to_string())
        .map_err(|error| friendly(error))?;
    let started = Instant::now();
    let mut out = String::new();
    for line in BufReader::new(response.into_reader()).lines() {
        if !alive() {
            return Ok(None);
        }
        if started.elapsed() > DEADLINE {
            return Err("翻译超时".into());
        }
        let Ok(line) = line else { continue };
        let Some(data) = line.strip_prefix("data:") else { continue };
        let data = data.trim();
        if data == "[DONE]" {
            break;
        }
        let Ok(value) = serde_json::from_str::<Value>(data) else { continue };
        let piece = value["choices"][0]["delta"]["content"].as_str().unwrap_or_default();
        if piece.is_empty() {
            continue;
        }
        out.push_str(piece);
        if let Ok(mut snap) = inner.lock() {
            snap.text.push_str(piece);
        }
    }
    let out = out.trim().to_owned();
    if out.is_empty() {
        return Err("DeepSeek 没有返回译文".into());
    }
    Ok(Some(out))
}

fn prompt(target: &str) -> String {
    let (name, extra) = match target {
        "en" => ("English", "Use natural, concise English. Keep the tone, tense and politeness level of the source."),
        "ja" => ("日本語", "自然で簡潔な日本語にしてください。原文の口調・時制・敬語の段階を保ってください。"),
        "ko" => ("한국어", "자연스럽고 간결한 한국어로 옮기세요. 원문의 말투와 시제, 높임말 단계를 유지하세요."),
        _ => ("简体中文", "译文自然、简洁，符合中文表达习惯；保留原文的语气、时态、否定和疑问。"),
    };
    format!(
        "你是专业翻译。把用户给出的文本翻译成{name}。\n要求：\n1. 只输出译文，不加解释、原文、引号或前后缀。\n2. {extra}\n3. 保留原文的段落与换行结构；专有名词用人所共知的译法，没有时音译或保留原文。\n4. 网络用语和俚语按语境意译。\n5. 原文省略主语时不擅自补出；句子没说完时保留未完成的语气。\n6. 输入不是{name}也照样翻译成{name}。\n7. 如果输入只是一个单词或很短的词组：第一行给释义，第二行给读音或简短补充说明。"
    )
}

fn friendly(error: ureq::Error) -> String {
    match error {
        ureq::Error::Status(code, _) => match code {
            400 => "请求格式错误".into(),
            401 => "API Key 无效".into(),
            402 => "DeepSeek 余额不足".into(),
            403 => "没有权限".into(),
            404 => "模型名不对".into(),
            429 => "请求太频繁，稍后再试".into(),
            500..=599 => "DeepSeek 服务端出错".into(),
            other => format!("HTTP {other}"),
        },
        ureq::Error::Transport(transport) => format!("连不上 DeepSeek：{transport}"),
    }
}

fn prefs_path() -> std::path::PathBuf {
    crate::model::config_dir().join("translate.json")
}

fn history_path() -> std::path::PathBuf {
    crate::model::config_dir().join("translate-history.json")
}

fn save_prefs(prefs: &Prefs) {
    let _ = std::fs::create_dir_all(crate::model::config_dir());
    if let Ok(text) = serde_json::to_string_pretty(prefs) {
        let _ = std::fs::write(prefs_path(), text);
    }
}

fn push_history(list: &Arc<Mutex<Vec<Hist>>>, source: &str, text: &str) {
    let Ok(mut list) = list.lock() else { return };
    list.retain(|item| item.source != source);
    list.insert(0, Hist { source: source.to_owned(), text: text.to_owned(), at: now() });
    list.truncate(HISTORY_MAX);
    if let Ok(text) = serde_json::to_string_pretty(&*list) {
        let _ = std::fs::create_dir_all(crate::model::config_dir());
        let _ = std::fs::write(history_path(), text);
    }
}

fn now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

fn entry() -> Result<keyring::Entry, String> {
    keyring::Entry::new("Daozai.Translate", "api_key").map_err(|_| "无法打开 Windows 凭据管理器".to_string())
}

/// 与「AI 额度」页的 DeepSeek 账号共用同一把 Key：那边连上/换掉，翻译跟着变。
pub fn linked_account() -> Option<String> {
    let config = crate::quota::Config::load();
    config
        .accounts
        .iter()
        .find(|a| a.provider == crate::quota::Provider::DeepSeek && a.enabled && a.slot.is_some())
        .or_else(|| config.accounts.iter().find(|a| a.provider == crate::quota::Provider::DeepSeek && a.slot.is_some()))
        .map(|account| account.alias.clone())
}

fn shared_deepseek_key() -> Result<String, String> {
    let config = crate::quota::Config::load();
    let account = config
        .accounts
        .iter()
        .find(|a| a.provider == crate::quota::Provider::DeepSeek && a.enabled && a.slot.is_some())
        .or_else(|| config.accounts.iter().find(|a| a.provider == crate::quota::Provider::DeepSeek && a.slot.is_some()))
        .ok_or_else(|| "还没在「AI 额度」里连接 DeepSeek".to_string())?;
    let slot = account.slot.as_deref().ok_or_else(|| "DeepSeek 账号缺少 Key".to_string())?;
    crate::quota::deepseek::stored_key(slot)
}

pub fn api_key() -> Result<String, String> {
    if let Ok(key) = shared_deepseek_key() {
        let key = key.trim().to_owned();
        if !key.is_empty() {
            return Ok(key);
        }
    }
    let key = entry()?.get_password().map_err(|error| match error {
        keyring::Error::NoEntry => "还没有可用的 DeepSeek API Key：请到「AI 额度」连接 DeepSeek".to_string(),
        _ => "暂时读不到已保存的 API Key".to_string(),
    })?;
    let key = key.trim().to_owned();
    if key.is_empty() {
        return Err("还没有可用的 DeepSeek API Key：请到「AI 额度」连接 DeepSeek".into());
    }
    Ok(key)
}

pub fn save_api_key(key: &str) -> Result<(), String> {
    let key = key.trim();
    if key.is_empty() || key.chars().any(char::is_whitespace) {
        return Err("请输入有效的 API Key".into());
    }
    entry()?.set_password(key).map_err(|_| "无法保存 API Key".to_string())
}

fn clipboard_text() -> Option<String> {
    clipboard_win::get_clipboard(clipboard_win::formats::Unicode).ok()
}

pub fn copy_text(text: &str) -> bool {
    crate::clipboard::copy_history(text)
}
