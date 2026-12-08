//! 诊断用：对比原始注册表读取与岛仔自己的读取结果。
fn main() {
    use windows::core::w;
    use windows::Win32::System::Registry::{RegCloseKey, RegOpenKeyExW, RegQueryValueExW, HKEY_CURRENT_USER, KEY_READ, REG_DWORD};
    unsafe {
        let mut key = Default::default();
        let opened = RegOpenKeyExW(
            HKEY_CURRENT_USER,
            w!("Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings"),
            0,
            KEY_READ,
            &mut key,
        );
        println!("open = {opened:?}");
        let mut data = [0u8; 4];
        let mut size = 4u32;
        let mut kind = REG_DWORD;
        let result = RegQueryValueExW(key, w!("ProxyEnable"), None, Some(&mut kind), Some(data.as_mut_ptr()), Some(&mut size));
        println!("query = {result:?}  is_ok = {}  size = {size}  data = {data:?}", result.is_ok());
        let _ = RegCloseKey(key);
    }
    println!("岛仔读到的系统代理 = {}", daozai::proxy::system_proxy_enabled());
}