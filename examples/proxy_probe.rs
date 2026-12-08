//! 诊断用：验证岛仔能否连上 Clash Verge 的控制管道并读到/改到状态。
//! 用法：cargo run --example proxy_probe -- [mode|node <名字>|delay]
fn main() {
    let proxy = daozai::proxy::Proxy::start();
    std::thread::sleep(std::time::Duration::from_millis(1500));
    let snapshot = proxy.snapshot();
    println!("connected = {}", snapshot.connected);
    println!("error     = {}", snapshot.error);
    println!("version   = {}", snapshot.version);
    println!("mode      = {}", snapshot.mode);
    println!("tun       = {}", snapshot.tun);
    println!("sysproxy  = {}", snapshot.sysproxy);
    println!("group     = {}", snapshot.group);
    println!("node      = {}", snapshot.node);
    println!("nodes     = {:?}", snapshot.nodes);
    println!("delay     = {:?}", snapshot.delay);
    println!("conns     = {}", snapshot.connections);
    println!("traffic   = ↑{} ↓{}", snapshot.upload, snapshot.download);

    let argument = std::env::args().nth(1).unwrap_or_default();
    if argument.is_empty() {
        return;
    }
    let result = match argument.as_str() {
        "mode" => proxy.act(daozai::proxy::Action::SetMode(
            std::env::args().nth(2).unwrap_or_else(|| "global".into()),
        )),
        "node" => proxy.act(daozai::proxy::Action::SelectNode(
            std::env::args().nth(2).unwrap_or_default(),
        )),
        "delay" => proxy.act(daozai::proxy::Action::TestDelay),
        other => {
            println!("未知参数 {other}");
            return;
        }
    };
    println!("动作结果 = {result:?}");
    std::thread::sleep(std::time::Duration::from_millis(1200));
    let after = proxy.snapshot();
    println!("之后：mode={} node={} delay={:?}", after.mode, after.node, after.delay);
}