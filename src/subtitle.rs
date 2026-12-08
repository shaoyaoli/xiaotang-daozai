//! 实时字幕：系统声音 → 语音识别 → DeepSeek 翻译。
//!
//! 识别交给本机的 Python 侧车（Wisland 自带的运行时里已经有 sherpa_onnx、soundcard），
//! Rust 只负责起进程、读 JSON 行、翻译，并把结果交给底部字幕条绘制。
use std::io::{BufRead, BufReader};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex, OnceLock};

use serde::{Deserialize, Serialize};

const MAX_LINES: usize = 3;

#[derive(Clone, Default)]
pub struct Line {
    pub src: String,
    pub dst: String,
}

pub struct State {
    pub running: bool,
    pub status: String,
    pub error: Option<String>,
    pub source: String,
    pub size: usize,
    pub lines: Vec<Line>,
    pub count: usize,
}

#[derive(Clone, Default, Serialize, Deserialize)]
struct Prefs {
    #[serde(default)]
    source: String,
    #[serde(default)]
    size: usize,
}

#[derive(Clone)]
pub struct Subtitle {
    inner: Arc<Mutex<State>>,
    child: Arc<Mutex<Option<Child>>>,
}

impl Subtitle {
    pub fn shared() -> Self {
        static SHARED: OnceLock<Subtitle> = OnceLock::new();
        SHARED.get_or_init(Subtitle::load).clone()
    }

    fn load() -> Self {
        let prefs = std::fs::read_to_string(prefs_path())
            .ok()
            .and_then(|text| serde_json::from_str::<Prefs>(&text).ok())
            .unwrap_or_default();
        let source = if prefs.source == "mic" { "mic".to_string() } else { "loopback".to_string() };
        let size = prefs.size.clamp(1, 3).max(1);
        Self {
            inner: Arc::new(Mutex::new(State {
                running: false,
                status: "未开始".into(),
                error: None,
                source,
                size,
                lines: Vec::new(),
                count: 0,
            })),
            child: Arc::new(Mutex::new(None)),
        }
    }

    pub fn snapshot(&self) -> (bool, String, Option<String>, String, usize, Vec<Line>, usize) {
        let Ok(state) = self.inner.lock() else { return (false, String::new(), None, "loopback".into(), 1, Vec::new(), 0) };
        (state.running, state.status.clone(), state.error.clone(), state.source.clone(), state.size, state.lines.clone(), state.count)
    }

    pub fn source(&self) -> String {
        self.inner.lock().map(|state| state.source.clone()).unwrap_or_else(|_| "loopback".into())
    }

    pub fn size(&self) -> usize {
        self.inner.lock().map(|state| state.size).unwrap_or(1)
    }

    pub fn active(&self) -> bool {
        self.inner.lock().map(|state| state.running).unwrap_or(false)
    }

    pub fn set_source(&self, source: &str) {
        let source = if source == "mic" { "mic" } else { "loopback" };
        if let Ok(mut state) = self.inner.lock() {
            state.source = source.to_owned();
        }
        self.save_prefs();
    }

    pub fn set_size(&self, size: usize) {
        if let Ok(mut state) = self.inner.lock() {
            state.size = size.clamp(1, 3);
        }
        self.save_prefs();
    }

    fn save_prefs(&self) {
        let Ok(state) = self.inner.lock() else { return };
        let prefs = Prefs { source: state.source.clone(), size: state.size };
        let _ = std::fs::create_dir_all(crate::model::config_dir());
        if let Ok(text) = serde_json::to_string_pretty(&prefs) {
            let _ = std::fs::write(prefs_path(), text);
        }
    }

    pub fn stop(&self) {
        if let Ok(mut slot) = self.child.lock() {
            if let Some(mut child) = slot.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
        if let Ok(mut state) = self.inner.lock() {
            state.running = false;
            state.status = "已停止".into();
        }
    }

    pub fn start(&self) -> Result<(), String> {
        self.stop();
        let python = python_path();
        if !std::path::Path::new(&python).exists() {
            return Err("找不到语音识别运行时（H:\\Wisland\\runtime\\python.exe）".into());
        }
        let script = script_path();
        if !std::path::Path::new(&script).exists() {
            return Err(format!("找不到字幕脚本：{script}"));
        }
        let source = self.source();
        let mut command = Command::new(&python);
        command
            .arg(&script)
            .arg("--source")
            .arg(&source)
            .env("PYTHONIOENCODING", "utf-8")
            .env("PYTHONUTF8", "1")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
        }
        let mut child = command.spawn().map_err(|error| format!("启动字幕识别失败：{error}"))?;
        let stdout = child.stdout.take();
        let stderr = child.stderr.take();
        if let Ok(mut slot) = self.child.lock() {
            *slot = Some(child);
        }
        if let Ok(mut state) = self.inner.lock() {
            state.running = true;
            state.status = "正在启动…".into();
            state.error = None;
            state.lines.clear();
            state.count = 0;
        }
        if let Some(stderr) = stderr {
            let inner = self.inner.clone();
            std::thread::spawn(move || {
                let reader = BufReader::new(stderr);
                for line in reader.lines().map_while(Result::ok) {
                    let text = line.trim();
                    if text.is_empty() {
                        continue;
                    }
                    if let Ok(mut state) = inner.lock() {
                        state.error = Some(text.chars().take(160).collect());
                    }
                }
            });
        }
        let Some(stdout) = stdout else { return Err("字幕进程没有输出管道".into()) };
        let inner = self.inner.clone();
        std::thread::spawn(move || {
            let reader = BufReader::new(stdout);
            for line in reader.lines().map_while(Result::ok) {
                let Ok(value) = serde_json::from_str::<serde_json::Value>(line.trim()) else { continue };
                match value["type"].as_str().unwrap_or_default() {
                    "ready" => {
                        if let Ok(mut state) = inner.lock() {
                            state.status = "聆听中".into();
                        }
                    }
                    "line" => {
                        let src = value["text"].as_str().unwrap_or_default().trim().to_owned();
                        if src.is_empty() {
                            continue;
                        }
                        if let Ok(mut state) = inner.lock() {
                            state.status = "识别中".into();
                            state.lines.push(Line { src: src.clone(), dst: String::new() });
                            if state.lines.len() > MAX_LINES {
                                let drop = state.lines.len() - MAX_LINES;
                                state.lines.drain(0..drop);
                            }
                            state.count += 1;
                        }
                        let translate = crate::translate::Translate::shared();
                        let dst = crate::translate::translate_blocking(
                            &src,
                            &translate.target(),
                            &translate.model(),
                        )
                        .unwrap_or_default();
                        if let Ok(mut state) = inner.lock() {
                            if let Some(last) = state.lines.iter_mut().rev().find(|item| item.src == src && item.dst.is_empty()) {
                                last.dst = dst;
                            }
                            state.status = "聆听中".into();
                        }
                    }
                    "error" => {
                        let message = value["message"].as_str().unwrap_or("识别出错").to_owned();
                        if let Ok(mut state) = inner.lock() {
                            state.error = Some(message);
                            state.status = "出错".into();
                        }
                    }
                    _ => {}
                }
            }
            if let Ok(mut state) = inner.lock() {
                state.running = false;
                if state.status != "出错" {
                    state.status = "已停止".into();
                }
            }
        });
        Ok(())
    }
}

fn prefs_path() -> std::path::PathBuf {
    crate::model::config_dir().join("subtitle.json")
}

fn python_path() -> String {
    if let Ok(path) = std::env::var("DAOZAI_PYTHON") {
        if !path.trim().is_empty() {
            return path;
        }
    }
    "H:\\Wisland\\runtime\\python.exe".to_string()
}

fn script_path() -> String {
    if let Ok(path) = std::env::var("DAOZAI_SUBTITLE") {
        if !path.trim().is_empty() {
            return path;
        }
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let candidate = dir.join("subtitle").join("live_subtitle.py");
            if candidate.exists() {
                return candidate.to_string_lossy().into_owned();
            }
        }
    }
    "H:\\Daozai\\subtitle\\live_subtitle.py".to_string()
}

/// 侧车是否还活着；进程意外退出时把状态收回到「已停止」。
impl Subtitle {
pub fn poll(&self) {
    let mut dead = false;
    if let Ok(mut slot) = self.child.lock() {
        if let Some(child) = slot.as_mut() {
            if matches!(child.try_wait(), Ok(Some(_))) {
                *slot = None;
                dead = true;
            }
        }
    }
    if dead {
        if let Ok(mut state) = self.inner.lock() {
            state.running = false;
            if state.status == "聆听中" || state.status == "正在启动…" || state.status == "识别中" {
                state.status = "已停止".into();
            }
        }
    }
}
}