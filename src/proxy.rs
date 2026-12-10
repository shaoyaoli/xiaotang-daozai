//! 系统代理开关：读 Clash Verge 的状态，开/关 Windows 系统代理。
//!
//! 传输与 Wisland 一致：Clash Verge 默认不开 HTTP external-controller，实际可用的是
//! 命名管道 `\\.\pipe\verge-mihomo-*`，在管道上手写 HTTP/1.1 请求，secret 从它生成的
//! config.yaml 读。轮询线程全进程只有一个，没连上时放慢频率。
use std::{fs, path::PathBuf, sync::{mpsc, Arc, Mutex}, time::{Duration, Instant}};

use serde_json::Value;

/// 一次读取得到的状态快照；界面只读这份数据。
#[derive(Clone, Default, Debug)]
pub struct Snapshot {
    /// Clash Verge 的控制管道是否可用。
    pub running: bool,
    /// Clash Verge 主程序（clash-verge.exe）是否在运行。
    pub app_running: bool,
    pub version: String,
    /// 系统代理当前是否打开（注册表 ProxyEnable）。
    pub sysproxy: bool,
    /// 系统代理地址，例如 127.0.0.1:7897。
    pub address: String,
    pub error: String,
}

#[derive(Clone, Debug)]
pub enum Action {
    /// 打开或关闭 Windows 系统代理。
    SetSysProxy(bool),
    /// 启动或关闭 Clash Verge 本体。
    SetApp(bool),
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

#[derive(Clone)]
pub struct Proxy {
    inner: Arc<Inner>,
}

impl Proxy {
    /// 进程内唯一句柄：界面、设置页、测试共用同一个轮询线程。
    /// 以前每个 App 实例各起一个线程去开管道和读注册表，测试里同时几百个，
    /// 把系统服务打崩过（0x3B），所以这里必须是单例。
    pub fn shared() -> Proxy {
        static SHARED: std::sync::OnceLock<Proxy> = std::sync::OnceLock::new();
        SHARED.get_or_init(Proxy::start).clone()
    }

    fn start() -> Proxy {
        let inner = Arc::new(Inner {
            snapshot: Mutex::new(Snapshot::default()),
            actions: Mutex::new(None),
        });
        let (tx, rx) = mpsc::channel::<(Action, mpsc::Sender<Reply>)>();
        *inner.actions.lock().unwrap_or_else(|e| e.into_inner()) = Some(tx);
        let worker = inner.clone();
        if crate::resources::PROXY.spawn(move || worker_loop(worker, rx)).is_none() {
            let mut snap = inner.snapshot.lock().unwrap_or_else(|e| e.into_inner());
            snap.error = "无法启动代理状态线程".into();
        }
        Proxy { inner }
    }

    pub fn snapshot(&self) -> Snapshot {
        self.inner.snapshot.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    pub fn act(&self, action: Action) -> Result<(), String> {
        self.act_within(action, Duration::from_secs(3))
    }

    fn act_within(&self, action: Action, timeout: Duration) -> Result<(), String> {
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

    /// 只有用户点了开关才调用：切系统代理，成功返回新状态。
    pub fn set_sysproxy(&self, enable: bool) -> Result<(), String> {
        self.act(Action::SetSysProxy(enable))
    }

    /// 只有用户点了开关才调用：启动或关闭 Clash Verge 本体。
    pub fn set_app_running(&self, run: bool) -> Result<(), String> {
        self.act_within(Action::SetApp(run), Duration::from_secs(8))
    }
}

fn worker_loop(inner: Arc<Inner>, rx: mpsc::Receiver<(Action, mpsc::Sender<Reply>)>) {
    let mut client = Client::discover();
    let mut last_refresh = Instant::now() - Duration::from_secs(10);
    loop {
        let running = inner.snapshot.lock().unwrap_or_else(|e| e.into_inner()).running;
        let interval = if running { Duration::from_secs(2) } else { Duration::from_secs(8) };
        match rx.recv_timeout(interval.min(Duration::from_millis(1200))) {
            Ok((action, reply)) => {
                let result = match action {
                    Action::Refresh => Ok(()),
                    Action::SetSysProxy(enable) => client.set_sysproxy(enable),
                    Action::SetApp(run) => {
                        // 拉起和结束都很快，进程状态交给这一轮的回读。
                        if run { start_verge() } else { stop_verge() }
                    }
                };
                client.refresh(&inner);
                let _ = reply.send(Reply::Done(result));
                last_refresh = Instant::now();
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {
                if last_refresh.elapsed() >= interval {
                    if !client.ready() {
                        client.reconnect();
                    }
                    client.refresh(&inner);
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
        !self.pipe.is_empty() && pipe_exists(&self.pipe)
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

    fn refresh(&self, inner: &Arc<Inner>) {
        let mut snapshot = Snapshot {
            sysproxy: read_sysproxy(),
            address: proxy_address(),
            app_running: verge_app_running(),
            ..Default::default()
        };
        match self.request("GET", "/version", None) {
            Ok(value) => {
                snapshot.running = true;
                snapshot.version = value.get("version").and_then(Value::as_str).unwrap_or("").to_string();
            }
            Err(error) => snapshot.error = error,
        }
        *inner.snapshot.lock().unwrap_or_else(|e| e.into_inner()) = snapshot;
    }

    fn set_sysproxy(&self, enable: bool) -> Result<(), String> {
        write_sysproxy(enable, &proxy_address())
    }
}

/// 读 Clash Verge 的运行时配置，取控制管道和 secret。
fn read_verge_config() -> (String, String) {
    for path in verge_config_paths("config.yaml") {
        let Ok(text) = fs::read_to_string(&path) else { continue };
        let pipe = yaml_value(&text, "external-controller-pipe").unwrap_or_default();
        let secret = yaml_value(&text, "secret").unwrap_or_default();
        if pipe.is_empty() {
            continue;
        }
        let full = if pipe.starts_with(r"\\") { pipe } else { format!(r"\\.\pipe\{pipe}") };
        if pipe_exists(&full) {
            return (full, secret);
        }
    }
    if let Some(name) = find_mihomo_pipe() {
        return (name, String::new());
    }
    (String::new(), String::new())
}

fn verge_config_paths(name: &str) -> Vec<PathBuf> {
    let mut paths = Vec::new();
    if let Some(appdata) = std::env::var_os("APPDATA") {
        paths.push(PathBuf::from(appdata).join("io.github.clash-verge-rev.clash-verge-rev").join(name));
    }
    paths.push(PathBuf::from(r"C:\Users\Public\io.github.clash-verge-rev.clash-verge-rev").join(name));
    paths
}

/// 系统代理地址：优先用 Clash Verge 配置里的 mixed-port，取不到就按默认 7897。
fn proxy_address() -> String {
    for path in verge_config_paths("config.yaml") {
        let Ok(text) = fs::read_to_string(&path) else { continue };
        if let Some(port) = yaml_value(&text, "mixed-port").filter(|value| value.chars().all(|c| c.is_ascii_digit())) {
            return format!("127.0.0.1:{port}");
        }
    }
    "127.0.0.1:7897".into()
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
        if lower.starts_with("verge-mihomo") {
            return Some(format!(r"\\.\pipe\{name}"));
        }
    }
    None
}

/// 在命名管道上发一个 HTTP/1.1 请求，返回响应正文。
fn pipe_request(pipe: &str, method: &str, path: &str, secret: &str, body: Option<&str>) -> Result<String, String> {
    use std::io::{Read, Write};
    use std::os::windows::fs::OpenOptionsExt;
    use windows::Win32::Storage::FileSystem::{FILE_SHARE_READ, FILE_SHARE_WRITE};

    let mut request = format!(
        "{method} {path} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\nAccept: application/json\r\n"
    );
    if !secret.is_empty() {
        request.push_str(&format!("Authorization: Bearer {secret}\r\n"));
    }
    if let Some(body) = body {
        request.push_str(&format!("Content-Type: application/json\r\nContent-Length: {}\r\n\r\n", body.len()));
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

// ————————————————— 系统代理 —————————————————

const INTERNET_SETTINGS: windows::core::PCWSTR =
    windows::core::w!("Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings");

/// 直接读一次注册表（诊断用，不经过轮询快照）。
pub fn system_proxy_enabled() -> bool {
    read_sysproxy()
}

fn read_sysproxy() -> bool {
    use windows::Win32::System::Registry::{RegCloseKey, RegOpenKeyExW, RegQueryValueExW, HKEY_CURRENT_USER, KEY_READ, REG_DWORD};
    unsafe {
        let mut key = Default::default();
        if RegOpenKeyExW(HKEY_CURRENT_USER, INTERNET_SETTINGS, 0, KEY_READ, &mut key).is_err() {
            return false;
        }
        let mut data = [0u8; 4];
        let mut size = 4u32;
        let mut kind = REG_DWORD;
        let result = RegQueryValueExW(key, windows::core::w!("ProxyEnable"), None, Some(&mut kind), Some(data.as_mut_ptr()), Some(&mut size));
        let _ = RegCloseKey(key);
        result.is_ok() && u32::from_le_bytes(data) != 0
    }
}

/// 写注册表的 ProxyEnable / ProxyServer，再通知系统设置已变，正在运行的程序立即生效。
fn write_sysproxy(enable: bool, address: &str) -> Result<(), String> {
    use windows::core::w;
    use windows::Win32::System::Registry::{
        RegCloseKey, RegOpenKeyExW, RegSetValueExW, HKEY_CURRENT_USER, KEY_READ, KEY_WRITE, REG_DWORD, REG_SZ,
    };
    unsafe {
        let mut key = Default::default();
        let opened = RegOpenKeyExW(HKEY_CURRENT_USER, INTERNET_SETTINGS, 0, KEY_READ | KEY_WRITE, &mut key);
        if opened.is_err() {
            return Err(format!("打开注册表失败：{opened:?}"));
        }
        let flag: u32 = if enable { 1 } else { 0 };
        let bytes = flag.to_le_bytes();
        let result = RegSetValueExW(key, w!("ProxyEnable"), 0, REG_DWORD, Some(&bytes));
        if result.is_err() {
            let _ = RegCloseKey(key);
            return Err(format!("写 ProxyEnable 失败：{result:?}"));
        }
        if enable {
            let wide: Vec<u16> = address.encode_utf16().chain(std::iter::once(0)).collect();
            let bytes = std::slice::from_raw_parts(wide.as_ptr() as *const u8, wide.len() * 2);
            let result = RegSetValueExW(key, w!("ProxyServer"), 0, REG_SZ, Some(bytes));
            if result.is_err() {
                let _ = RegCloseKey(key);
                return Err(format!("写 ProxyServer 失败：{result:?}"));
            }
        }
        let _ = RegCloseKey(key);
    }
    notify_proxy_changed();
    Ok(())
}

fn notify_proxy_changed() {
    use windows::Win32::Networking::WinInet::{InternetSetOptionW, INTERNET_OPTION_REFRESH, INTERNET_OPTION_SETTINGS_CHANGED};
    unsafe {
        let _ = InternetSetOptionW(None, INTERNET_OPTION_SETTINGS_CHANGED, None, 0);
        let _ = InternetSetOptionW(None, INTERNET_OPTION_REFRESH, None, 0);
    }
}

// ————————————————— Clash Verge 本体 —————————————————

const VERGE_EXE: &str = "clash-verge.exe";
/// 代理核心，随 Clash Verge 一起起来。
const CORE_EXE: &str = "verge-mihomo.exe";
const VERGE_EXE_PRETTY: &str = "Clash Verge.exe";

/// 列出所有 clash-verge.exe 进程，顺带带上可读出来的可执行路径。
fn verge_procs() -> Vec<(u32, Option<PathBuf>)> {
    procs_named(VERGE_EXE)
}

/// 按进程名（不区分大小写）列进程，顺带读出可执行路径。
fn procs_named(wanted: &str) -> Vec<(u32, Option<PathBuf>)> {
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
    };
    use windows::Win32::System::Threading::{OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};

    let mut found = Vec::new();
    unsafe {
        let Ok(snapshot) = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) else { return found };
        let mut entry = PROCESSENTRY32W { dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32, ..Default::default() };
        if Process32FirstW(snapshot, &mut entry).is_ok() {
            loop {
                let name = String::from_utf16_lossy(&entry.szExeFile);
                if name.trim_end_matches('\0').eq_ignore_ascii_case(wanted) {
                    let pid = entry.th32ProcessID;
                    let mut path = None;
                    if let Ok(handle) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) {
                        path = process_path(handle);
                        let _ = CloseHandle(handle);
                    }
                    found.push((pid, path));
                }
                if Process32NextW(snapshot, &mut entry).is_err() {
                    break;
                }
            }
        }
        let _ = CloseHandle(snapshot);
    }
    found
}

fn process_path(handle: windows::Win32::Foundation::HANDLE) -> Option<PathBuf> {
    use windows::core::PWSTR;
    use windows::Win32::System::Threading::QueryFullProcessImageNameW;

    let mut buffer = [0u16; 1024];
    let mut len = buffer.len() as u32;
    unsafe {
        QueryFullProcessImageNameW(handle, windows::Win32::System::Threading::PROCESS_NAME_WIN32, PWSTR(buffer.as_mut_ptr()), &mut len).ok()?;
    }
    Some(PathBuf::from(String::from_utf16_lossy(&buffer[..len as usize])))
}

fn verge_app_running() -> bool {
    !verge_procs().is_empty()
}

/// 找 Clash Verge 主程序：先问正在跑的进程，再看常见安装位，最后扫各固定盘的一到两层目录。
fn verge_exe_path() -> Option<PathBuf> {
    if let Some(path) = verge_procs().into_iter().find_map(|(_, path)| path) {
        if path.is_file() {
            return Some(path);
        }
    }
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Some(local) = std::env::var_os("LOCALAPPDATA") {
        let base = PathBuf::from(local).join("Programs");
        for dir in ["clash-verge", "Clash Verge", "clash-verge-rev", "Clash Verge Rev"] {
            candidates.push(base.join(dir).join(VERGE_EXE_PRETTY));
            candidates.push(base.join(dir).join(VERGE_EXE));
        }
    }
    for root in [r"C:\Program Files", r"C:\Program Files (x86)"] {
        for dir in ["Clash Verge", "Clash Verge Rev", "clash-verge"] {
            candidates.push(PathBuf::from(root).join(dir).join(VERGE_EXE_PRETTY));
            candidates.push(PathBuf::from(root).join(dir).join(VERGE_EXE));
        }
    }
    if let Some(found) = candidates.into_iter().find(|path| path.is_file()) {
        return Some(found);
    }
    scan_drives_for_verge()
}

fn scan_drives_for_verge() -> Option<PathBuf> {
    use windows::Win32::Storage::FileSystem::GetDriveTypeW;
    use windows::core::HSTRING;

    const DRIVE_FIXED: u32 = 3;
    for letter in b'C'..=b'Z' {
        let root = format!("{}:\\", letter as char);
        unsafe {
            if GetDriveTypeW(&HSTRING::from(root.as_str())) != DRIVE_FIXED {
                continue;
            }
        }
        let Ok(entries) = fs::read_dir(&root) else { continue };
        // 只看名字里带 clash / verge 的目录，别把整盘都翻一遍。
        for entry in entries.flatten() {
            let dir = entry.path();
            if !dir.is_dir() {
                continue;
            }
            let name = dir.file_name().unwrap_or_default().to_string_lossy().to_lowercase();
            let relevant = name.contains("clash") || name.contains("verge");
            let here = find_exe_in(&dir);
            if relevant && here.is_some() {
                return here;
            }
            if !relevant {
                continue;
            }
            let Ok(inner) = fs::read_dir(&dir) else { continue };
            for sub in inner.flatten() {
                let sub = sub.path();
                if !sub.is_dir() {
                    continue;
                }
                for name in [VERGE_EXE_PRETTY, VERGE_EXE] {
                    let path = sub.join(name);
                    if path.is_file() {
                        return Some(path);
                    }
                }
            }
        }
    }
    None
}

fn find_exe_in(dir: &std::path::Path) -> Option<PathBuf> {
    for name in [VERGE_EXE_PRETTY, VERGE_EXE] {
        let path = dir.join(name);
        if path.is_file() {
            return Some(path);
        }
    }
    None
}

/// 拉起 Clash Verge：走 ShellExecute，参数由 shell 处理，子进程不受本进程生命周期影响。
fn start_verge() -> Result<(), String> {
    use windows::core::{HSTRING, PCWSTR};
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::Shell::ShellExecuteW;
    use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

    if verge_app_running() {
        return Ok(());
    }
    let exe = verge_exe_path().ok_or_else(|| "没找到 Clash Verge 主程序".to_string())?;
    let file = HSTRING::from(exe.to_string_lossy().to_string());
    let dir = exe
        .parent()
        .map(|dir| HSTRING::from(dir.to_string_lossy().to_string()))
        .unwrap_or_default();
    let result = unsafe {
        ShellExecuteW(
            HWND::default(),
            windows::core::w!("open"),
            PCWSTR::from_raw(file.as_ptr()),
            PCWSTR::null(),
            PCWSTR::from_raw(dir.as_ptr()),
            SW_SHOWNORMAL,
        )
    };
    // 返回值 <= 32 表示失败。
    if result.0 as usize <= 32 {
        return Err("启动 Clash Verge 失败".into());
    }
    // 核心由服务拉起，等端口通了再把系统代理指过去，否则刚起来那几秒网页会打不开。
    let address = proxy_address();
    if sysproxy_wanted() {
        for _ in 0..40 {
            if port_open(&address) {
                break;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        write_sysproxy(true, &address)?;
    }
    Ok(())
}

/// Verge 自己配置里是否开着系统代理，默认按开处理。
fn sysproxy_wanted() -> bool {
    for path in verge_config_paths("verge.yaml") {
        let Ok(text) = fs::read_to_string(&path) else { continue };
        if let Some(value) = yaml_value(&text, "enable_system_proxy") {
            return value.trim() != "false";
        }
    }
    true
}

/// 地址上有没有程序在监听，用来等核心就绪。
fn port_open(address: &str) -> bool {
    use std::net::{TcpStream, ToSocketAddrs};

    let Ok(mut addrs) = address.to_socket_addrs() else { return false };
    let Some(addr) = addrs.next() else { return false };
    TcpStream::connect_timeout(&addr, Duration::from_millis(150)).is_ok()
}

/// 结束指定名字的所有进程，返回成功结束的个数。
fn kill_named(name: &str) -> usize {
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::Threading::{OpenProcess, TerminateProcess, PROCESS_TERMINATE};

    let mut killed = 0;
    for (pid, _) in procs_named(name) {
        unsafe {
            if let Ok(handle) = OpenProcess(PROCESS_TERMINATE, false, pid) {
                if TerminateProcess(handle, 0).is_ok() {
                    killed += 1;
                }
                let _ = CloseHandle(handle);
            }
        }
    }
    killed
}

/// 彻底关停：先退主程序，再停核心，最后关掉系统代理，保证流量不再走 Clash。
fn stop_verge() -> Result<(), String> {
    kill_named(VERGE_EXE);
    kill_named(CORE_EXE);
    // 服务可能在主程序退出时把核心又拉起来，等一下再补一刀。
    std::thread::sleep(Duration::from_millis(400));
    if kill_named(CORE_EXE) > 0 {
        std::thread::sleep(Duration::from_millis(250));
    }
    // 系统代理先关掉，否则没有程序在 7897 上接活，浏览器会直接打不开网页。
    let proxy_result = write_sysproxy(false, &proxy_address());
    std::thread::sleep(Duration::from_millis(150));

    // 核心由 clash-verge-service 以系统权限拉起，普通权限杀不掉；系统代理已关、TUN 没开，
    // 流量到此已经是直连，核心留着也不会被用到。
    if !procs_named(CORE_EXE).is_empty() {
        let _ = kill_named(CORE_EXE);
    }
    proxy_result
}