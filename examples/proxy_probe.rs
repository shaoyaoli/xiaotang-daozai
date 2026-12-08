//! 诊断用：确认能读到 Clash Verge 状态，并能切系统代理开关。
//! 用法：cargo run --example proxy_probe -- [on|off]
fn main() {
    let proxy = daozai::proxy::Proxy::shared();
    std::thread::sleep(std::time::Duration::from_millis(2600));
    let snapshot = proxy.snapshot();
    println!("Clash 在运行 = {}", snapshot.running);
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
        _ => {}
    }
}
