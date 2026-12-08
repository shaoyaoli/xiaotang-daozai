//! Clash Verge / mihomo 代理状态与控制。
//!
//! 传输与 Wisland 一致：优先 HTTP external-controller；它通常只在 Clash Verge 里作为
//! 可选项存在（本机默认没开），实际可用的是命名管道 `\\.\pipe\verge-mihomo-*`，
//! 在管道上手写 HTTP/1.1 请求。所有请求都带 `Authorization: Bearer <secret>`，
//! secret 从 Clash Verge 生成的 config.yaml 读取。
use std::{fs, path::PathBuf, sync::{mpsc, Arc, Mutex}, time::{Duration, Instant}};

use serde_json::Value;

/// 一次读取得到的状态快照；界面只读这份数据。
#[derive(Clone, Default, Debug)]
pub struct Snapshot {
    pub connected: bool,
    pub error: String,
    pub version: String,
    /// rule / global / direct
    pub mode: String,
    pub tun: bool,
    pub sysproxy: bool,
    /// 当前选中的策略组（第一个 Selector）
    pub group: String,
    pub node: String,
    pub nodes: Vec<String>,
    /// 当前节点的最近一次测速结果（毫秒）
    pub delay: Option<u32>,
    pub upload: u64,
    pub download: u64,
    pub connections: u32,
    pub sampled_at: Option<Instant>,
}

/// 界面向后台线程发起的操作。
#[derive(Clone, Debug)]
pub enum Action {
    SetMode(String),
    SelectNode(String),
    TestDelay,
    Refresh,
}

#[derive(Debug)]
enum Reply {
    Done(Result<(), String>),
}

struct Inner {
    snapshot: Mutex<Snapshot>,
    actions: Mutex<Option<mpsc::Sender<(Action, mpsc::Sender<Reply>)>>>,
}

/// 共享句柄：界面持有它读状态、发动作。
#[derive(Clone)]
pub struct Proxy {
    inner: Arc<Inner>,
}

impl Proxy {
    pub fn start() -> Proxy {
        let inner = Arc::new(Inner { snapshot: Mutex::new(Snapshot::default()), actions: Mutex::new(None) });
        let (tx, rx) = mpsc::channel::<(Action, mpsc::Sender<Reply>)>();
        *inner.actions.lock().unwrap_or_else(|e| e.into_inner()) = Some(tx);
        let worker = inner.clone();
        let spawned = crate::resources::PROXY.spawn(move || worker_loop(worker, rx)).is_some();
        if !spawned {
            let mut snap = inner.snapshot.lock().unwrap_or_else(|e| e.into_inner());
            snap.error = "无法启动代理状态线程".into();
        }
        Proxy { inner }
    }

    /// 进程内唯一的代理句柄：界面、设置页、测试共用同一个轮询线程。
    /// 以前每个 App 实例各起一个线程去开管道和读注册表，测试里同时几百个，
    /// 直接把系统服务打崩过（0x3B），所以这里必须是单例。
    pub fn shared() -> Proxy {
        static SHARED: std::sync::OnceLock<Proxy> = std::sync::OnceLock::new();
        SHARED.get_or_init(Proxy::start).clone()
    }

    pub fn snapshot(&self) -> Snapshot {
        self.inner.snapshot.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    /// 同步执行一个操作（内部最多等 3 秒）。
    pub fn act(&self, action: Action) -> Result<(), String> {
        let tx = {
            let guard = self.inner.actions.lock().unwrap_or_else(|e| e.into_inner());
            guard.as_ref().cloned()
        };
        let Some(tx) = tx else { return Err("代理线程未启动".into()) };
        let (reply_tx, reply_rx) = mpsc::channel();
        tx.send((action, reply_tx)).map_err(|_| "代理线程已退出".to_string())?;
        match reply_rx.recv_timeout(Duration::from_secs(3)) {
            Ok(Reply::Done(result)) => result,
            Err(_) => Err("操作超时".into()),
        }
    }
}

fn worker_loop(inner: Arc<Inner>, rx: mpsc::Receiver<(Action, mpsc::Sender<Reply>)>) {
    let mut client = Client::discover();
    let mut last_refresh = Instant::now() - Duration::from_secs(10);
    loop {
        // 连上时 2 秒刷新一次；没连上时放慢到 8 秒，只是偶尔看一眼 Clash 起没起。
        let connected = inner.snapshot.lock().unwrap_or_else(|e| e.into_inner()).connected;
        let interval = if connected { Duration::from_secs(2) } else { Duration::from_secs(8) };
        let wait = interval.min(Duration::from_millis(1200));
        // 先处理动作，顺带做一次刷新。
        match rx.recv_timeout(wait) {
            Ok((action, reply)) => {
                let result = match action {
                    Action::Refresh => Ok(()),
                    Action::SetMode(mode) => client.set_mode(&mode),
                    Action::SelectNode(node) => client.select_node(&node),
                    Action::TestDelay => client.test_delay(),
                };
                if result.is_ok() {
                    client.refresh(&inner);
                } else if let Err(message) = &result {
                    if client.reconnect() {
                        client.refresh(&inner);
                    } else {
                        let mut snap = inner.snapshot.lock().unwrap_or_else(|e| e.into_inner());
                        snap.connected = false;
                        snap.error = message.clone();
                    }
                }
                let _ = reply.send(Reply::Done(result));
                last_refresh = Instant::now();
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {
                if last_refresh.elapsed() >= interval {
                    if !client.ready() && !client.reconnect() {
                        let mut snap = inner.snapshot.lock().unwrap_or_else(|e| e.into_inner());
                        snap.connected = false;
                        if snap.error.is_empty() {
                            snap.error = "Clash Verge 未运行".into();
                        }
                    } else {
                        client.refresh(&inner);
                    }
                    last_refresh = Instant::now();
                }
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
        }
    }
}

// ————————————————— 传输层 —————————————————

struct Client {
    pipe: String,
    secret: String,
}

impl Client {
    fn discover() -> Client {
        let (pipe, secret) = read_verge_config();
        Client { pipe, secret }
    }

    fn ready(&self) -> bool {
        !self.pipe.is_empty()
    }

    fn reconnect(&mut self) -> bool {
        let (pipe, secret) = read_verge_config();
        if pipe.is_empty() {
            return false;
        }
        self.pipe = pipe;
        self.secret = secret;
        true
    }

    fn request(&self, method: &str, path: &str, body: Option<&str>) -> Result<Value, String> {
        if self.pipe.is_empty() {
            return Err("未找到 mihomo 控制管道".into());
        }
        let text = pipe_request(&self.pipe, method, path, &self.secret, body)?;
        if text.trim().is_empty() {
            return Ok(Value::Null);
        }
        serde_json::from_str(&text).map_err(|e| format!("响应不是 JSON：{e}"))
    }

    fn refresh(&mut self, inner: &Arc<Inner>) {
        let mut snap = Snapshot { connected: true, ..Default::default() };
        snap.sysproxy = read_sysproxy();
        match self.request("GET", "/version", None) {
            Ok(value) => snap.version = value.get("version").and_then(Value::as_str).unwrap_or("").to_string(),
            Err(error) => {
                snap.connected = false;
                snap.error = error;
                *inner.snapshot.lock().unwrap_or_else(|e| e.into_inner()) = snap;
                return;
            }
        }
        if let Ok(configs) = self.request("GET", "/configs", None) {
            snap.mode = configs.get("mode").and_then(Value::as_str).unwrap_or("rule").to_string();
            snap.tun = configs.get("tun").and_then(|t| t.get("enable")).and_then(Value::as_bool).unwrap_or(false);
        }
        if let Ok(proxies) = self.request("GET", "/proxies", None) {
            if let Some(map) = proxies.get("proxies").and_then(Value::as_object) {
                let mut chosen: Option<(String, Vec<String>, String)> = None;
                for (name, info) in map {
                    let kind = info.get("type").and_then(Value::as_str).unwrap_or("");
                    if !matches!(kind, "Selector" | "URLTest" | "Fallback" | "LoadBalance" | "Relay") {
                        continue;
                    }
                    if matches!(name.as_str(), "GLOBAL" | "DIRECT" | "REJECT" | "PASS") {
                        continue;
                    }
                    let now = info.get("now").and_then(Value::as_str).unwrap_or("").to_string();
                    let all: Vec<String> = info
                        .get("all")
                        .and_then(Value::as_array)
                        .map(|items| items.iter().filter_map(Value::as_str).map(str::to_string).collect())
                        .unwrap_or_default();
                    // 组选择：优先名为 Proxy 的组，否则取第一个可用选择器。
                    let preferred = chosen.as_ref().map(|(current, _, _)| current != "Proxy").unwrap_or(true);
                    if preferred {
                        chosen = Some((name.clone(), all, now));
                    }
                }
                if let Some((group, all, now)) = chosen {
                    // 当前节点的延迟来自该组节点的单独条目。
                    if let Some(info) = map.get(&now) {
                        snap.delay = info
                            .get("history")
                            .and_then(Value::as_array)
                            .and_then(|history| history.last())
                            .and_then(|last| last.get("delay"))
                            .and_then(Value::as_u64)
                            .map(|delay| delay as u32);
                    }
                    snap.group = group;
                    snap.nodes = all;
                    snap.node = now;
                }
            }
        }
        if let Ok(connections) = self.request("GET", "/connections", None) {
            if let Some(items) = connections.get("connections").and_then(Value::as_array) {
                snap.connections = items.len() as u32;
                let mut up = 0u64;
                let mut down = 0u64;
                for item in items {
                    up += item.get("upload").and_then(Value::as_u64).unwrap_or(0);
                    down += item.get("download").and_then(Value::as_u64).unwrap_or(0);
                }
                snap.upload = up;
                snap.download = down;
            }
        }
        snap.sampled_at = Some(Instant::now());
        *inner.snapshot.lock().unwrap_or_else(|e| e.into_inner()) = snap;
    }

    fn set_mode(&self, mode: &str) -> Result<(), String> {
        let body = format!(r#"{{"mode":"{mode}"}}"#);
        self.request("PATCH", "/configs", Some(&body)).map(|_| ())
    }

    /// 取当前主选择器：(组名, 当前节点)。Proxy 组优先，其次第一个 Selector。
    fn current_group(&self) -> Result<(String, String), String> {
        let proxies = self.request("GET", "/proxies", None)?;
        let map = proxies
            .get("proxies")
            .and_then(Value::as_object)
            .ok_or_else(|| "没有可切换的策略组".to_string())?;
        let pick = |name: &String, info: &Value| {
            matches!(info.get("type").and_then(Value::as_str), Some("Selector"))
                && name.as_str() != "GLOBAL"
        };
        let entry = map
            .get("Proxy")
            .filter(|info| pick(&"Proxy".to_string(), info))
            .map(|info| ("Proxy".to_string(), info))
            .or_else(|| {
                map.iter()
                    .find(|(name, info)| pick(name, info))
                    .map(|(name, info)| (name.clone(), info))
            });
        let (group, info) = entry.ok_or_else(|| "没有可切换的策略组".to_string())?;
        let now = info.get("now").and_then(Value::as_str).unwrap_or("").to_string();
        Ok((group, now))
    }

    fn select_node(&self, node: &str) -> Result<(), String> {
        let (group, _) = self.current_group()?;
        let body = serde_json::json!({ "name": node }).to_string();
        self.request("PUT", &format!("/proxies/{}", encode(&group)), Some(&body)).map(|_| ())
    }

    fn test_delay(&self) -> Result<(), String> {
        // 只测当前选中节点，超时 2 秒。
        let (_, node) = self.current_group()?;
        if node.is_empty() {
            return Err("当前没有选中节点".into());
        }
        let path = format!(
            "/proxies/{}/delay?timeout=2000&url=http%3A%2F%2Fwww.gstatic.com%2Fgenerate_204",
            encode(&node)
        );
        self.request("GET", &path, None).map(|_| ())
    }
}

fn encode(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for byte in value.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => out.push(byte as char),
            _ => out.push_str(&format!("%{byte:02X}")),
        }
    }
    out
}

/// 读 Clash Verge 的运行时配置，取控制管道和 secret。
fn read_verge_config() -> (String, String) {
    let mut dirs: Vec<PathBuf> = Vec::new();
    if let Some(appdata) = std::env::var_os("APPDATA") {
        dirs.push(PathBuf::from(appdata).join("io.github.clash-verge-rev.clash-verge-rev"));
    }
    dirs.push(PathBuf::from(r"C:\Users\Public\io.github.clash-verge-rev.clash-verge-rev"));
    for dir in dirs {
        let path = dir.join("config.yaml");
        let Ok(text) = fs::read_to_string(&path) else { continue };
        let pipe = yaml_value(&text, "external-controller-pipe").unwrap_or_default();
        let secret = yaml_value(&text, "secret").unwrap_or_default();
        if !pipe.is_empty() {
            let full = if pipe.starts_with(r"\\") { pipe } else { format!(r"\\.\pipe\{pipe}") };
            if pipe_exists(&full) {
                return (full, secret);
            }
        }
    }
    // 配置里没写管道时，退回到枚举 `\\.\pipe\` 找 verge-mihomo。
    if let Some(name) = find_mihomo_pipe() {
        return (name, String::new());
    }
    (String::new(), String::new())
}

fn yaml_value(text: &str, key: &str) -> Option<String> {
    for line in text.lines() {
        let trimmed = line.trim_start();
        let Some(rest) = trimmed.strip_prefix(key) else { continue };
        let Some(rest) = rest.strip_prefix(':') else { continue };
        let value = rest.trim().trim_matches('"').trim_matches('\'').trim();
        if value.is_empty() || value == "''" {
            return None;
        }
        return Some(value.to_string());
    }
    None
}

fn pipe_exists(path: &str) -> bool {
    use windows::core::HSTRING;
    use windows::Win32::Foundation::GENERIC_READ;
    use windows::Win32::Storage::FileSystem::{CreateFileW, FILE_SHARE_READ, FILE_SHARE_WRITE, OPEN_EXISTING};
    unsafe {
        let name = HSTRING::from(path);
        let handle = CreateFileW(
            &name,
            GENERIC_READ.0,
            FILE_SHARE_READ | FILE_SHARE_WRITE,
            None,
            OPEN_EXISTING,
            Default::default(),
            None,
        );
        match handle {
            Ok(handle) => {
                let _ = windows::Win32::Foundation::CloseHandle(handle);
                true
            }
            Err(_) => false,
        }
    }
}

fn find_mihomo_pipe() -> Option<String> {
    let entries = fs::read_dir(r"\\.\pipe\").ok()?;
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        let lower = name.to_lowercase();
        if lower.starts_with("verge-mihomo") && !lower.starts_with("clash-verge-service") {
            let full = format!(r"\\.\pipe\{name}");
            return Some(full);
        }
    }
    None
}

/// 在命名管道上发一个 HTTP/1.1 请求，返回响应正文。
fn pipe_request(pipe: &str, method: &str, path: &str, secret: &str, body: Option<&str>) -> Result<String, String> {
    use std::io::{Read, Write};
    use std::os::windows::fs::OpenOptionsExt;
    use windows::Win32::Storage::FileSystem::{FILE_FLAG_OVERLAPPED, FILE_SHARE_READ, FILE_SHARE_WRITE};

    let _ = FILE_FLAG_OVERLAPPED;
    let mut request = format!(
        "{method} {path} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\nAccept: application/json\r\n"
    );
    if !secret.is_empty() {
        request.push_str(&format!("Authorization: Bearer {secret}\r\n"));
    }
    if let Some(body) = body {
        request.push_str(&format!("Content-Type: application/json\r\nContent-Length: {}\r\n", body.len()));
        request.push_str("\r\n");
        request.push_str(body);
    } else {
        request.push_str("\r\n");
    }

    let mut file = std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .share_mode((FILE_SHARE_READ | FILE_SHARE_WRITE).0)
        .open(pipe)
        .map_err(|e| format!("打开管道失败：{e}"))?;
    file.write_all(request.as_bytes()).map_err(|e| format!("写入管道失败：{e}"))?;
    let mut buffer = Vec::new();
    let mut chunk = [0u8; 65536];
    loop {
        match file.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => {
                buffer.extend_from_slice(&chunk[..n]);
                if response_complete(&buffer) {
                    break;
                }
            }
            Err(error) if error.kind() == std::io::ErrorKind::BrokenPipe => break,
            Err(error) => return Err(format!("读取管道失败：{error}")),
        }
    }
    parse_response(&buffer)
}

fn response_complete(buffer: &[u8]) -> bool {
    let Some(pos) = find_header_end(buffer) else { return false };
    let head = String::from_utf8_lossy(&buffer[..pos]).to_lowercase();
    let body = &buffer[pos + 4..];
    if head.contains("transfer-encoding: chunked") {
        return body.ends_with(b"0\r\n\r\n");
    }
    for line in head.lines() {
        if let Some(value) = line.strip_prefix("content-length:") {
            return value.trim().parse::<usize>().map(|len| body.len() >= len).unwrap_or(false);
        }
    }
    false
}

fn find_header_end(buffer: &[u8]) -> Option<usize> {
    buffer.windows(4).position(|window| window == b"\r\n\r\n")
}

fn parse_response(raw: &[u8]) -> Result<String, String> {
    let pos = find_header_end(raw).ok_or_else(|| "响应不完整".to_string())?;
    let head = String::from_utf8_lossy(&raw[..pos]).to_string();
    let mut lines = head.lines();
    let status_line = lines.next().unwrap_or("");
    let status = status_line.split_whitespace().nth(1).and_then(|s| s.parse::<u16>().ok()).unwrap_or(0);
    let mut chunked = false;
    let mut length: Option<usize> = None;
    for line in lines {
        let lower = line.to_lowercase();
        if lower.starts_with("transfer-encoding:") && lower.contains("chunked") {
            chunked = true;
        }
        if let Some(value) = lower.strip_prefix("content-length:") {
            length = value.trim().parse().ok();
        }
    }
    let mut body = raw[pos + 4..].to_vec();
    if chunked {
        body = dechunk(&body);
    } else if let Some(length) = length {
        body.truncate(length);
    }
    let text = String::from_utf8_lossy(&body).to_string();
    if (200..300).contains(&status) {
        Ok(text)
    } else {
        Err(format!("HTTP {status}"))
    }
}

fn dechunk(data: &[u8]) -> Vec<u8> {
    let mut out = Vec::new();
    let mut index = 0usize;
    while index < data.len() {
        let Some(eol) = data[index..].windows(2).position(|w| w == b"\r\n") else { break };
        let size_text = String::from_utf8_lossy(&data[index..index + eol]);
        let size_text = size_text.split(';').next().unwrap_or("").trim();
        let Ok(size) = usize::from_str_radix(size_text, 16) else { break };
        index += eol + 2;
        if size == 0 || index + size > data.len() {
            break;
        }
        out.extend_from_slice(&data[index..index + size]);
        index += size + 2;
    }
    out
}

fn read_sysproxy() -> bool {
    use windows::core::w;
    use windows::Win32::System::Registry::{RegCloseKey, RegOpenKeyExW, RegQueryValueExW, HKEY_CURRENT_USER, KEY_READ, REG_DWORD};
    unsafe {
        let mut key = Default::default();
        if RegOpenKeyExW(
            HKEY_CURRENT_USER,
            w!("Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings"),
            0,
            KEY_READ,
            &mut key,
        )
        .is_err()
        {
            return false;
        }
        let mut data = [0u8; 4];
        let mut size = 4u32;
        let mut kind = REG_DWORD;
        let result = RegQueryValueExW(key, w!("ProxyEnable"), None, Some(&mut kind), Some(data.as_mut_ptr()), Some(&mut size));
        let _ = RegCloseKey(key);
        result.is_ok() && u32::from_le_bytes(data) != 0
    }
}
