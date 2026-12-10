//! 诊断用：确认能读到 Clash Verge 状态，并能切系统代理开关。
//! 用法：cargo run --example proxy_probe -- [on|off]
fn main() {
    let proxy = daozai::proxy::Proxy::shared();
    std::thread::sleep(std::time::Duration::from_millis(2600));
    let snapshot = proxy.snapshot();
    println!("Clash 在运行 = {}", snapshot.running);
    println!("Verge 主程序 = {}", snapshot.app_running);
    println!("版本        = {}", snapshot.version);
    println!("系统代理    = {}", snapshot.sysproxy);
    println!("代理地址    = {}", snapshot.address);
    println!("错误        = {}", snapshot.error);
    println!("直接读注册表 = {}", daozai::proxy::system_proxy_enabled());

    match std::env::args().nth(1).as_deref() {
        Some("on") | Some("off") => {
            let target = std::env::args().nth(1).as_deref() == Some("on");
            let result = proxy.set_sysproxy(target);
            println!("切换为 {target} 的结果 = {result:?}");
            std::thread::sleep(std::time::Duration::from_millis(600));
            println!("之后再读 = {}", proxy.snapshot().sysproxy);
        }
        Some("app-on") | Some("app-off") => {
            let target = std::env::args().nth(1).as_deref() == Some("app-on");
            let started = std::time::Instant::now();
            let result = proxy.set_app_running(target);
            println!("启停 Verge {target} 的结果 = {result:?}，耗时 {:?}", started.elapsed());
            std::thread::sleep(std::time::Duration::from_millis(800));
            println!("之后再读 app_running = {}", proxy.snapshot().app_running);
        }
        _ => {}
    }
}
