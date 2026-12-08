//! 诊断用：列出当前所有音频会话及其进程、AUMID、音量。
//! 用于排查岛仔音乐页音量无法调节的问题（SMTC 身份与音频会话身份的对应关系）。
use std::{thread::sleep, time::Duration};

use windows::{core::{Interface, PWSTR}, Win32::{
    Media::Audio::{
        AudioSessionStateExpired, IAudioSessionControl2, IAudioSessionManager2,
        IMMDeviceEnumerator, ISimpleAudioVolume, MMDeviceEnumerator, DEVICE_STATE_ACTIVE, eRender,
    },
    Storage::Packaging::Appx::GetApplicationUserModelId,
    System::{Com::{CoCreateInstance, CoInitializeEx, CLSCTX_ALL, COINIT_MULTITHREADED}, Threading::{OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION}},
}};

fn image_name(pid: u32) -> String {
    unsafe {
        let Ok(h) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) else { return "<无权限>".into() };
        let mut buf = [0u16; 1024];
        let mut len = buf.len() as u32;
        let ok = windows::Win32::System::Threading::QueryFullProcessImageNameW(h, Default::default(), PWSTR(buf.as_mut_ptr()), &mut len).is_ok();
        let _ = windows::Win32::Foundation::CloseHandle(h);
        if !ok { return "<读取失败>".into() }
        String::from_utf16_lossy(&buf[..len as usize])
    }
}

fn aumid(pid: u32) -> Option<String> {
    unsafe {
        let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let mut id = [0u16; 512];
        let mut len = id.len() as u32;
        let r = GetApplicationUserModelId(h, &mut len, PWSTR(id.as_mut_ptr()));
        let _ = windows::Win32::Foundation::CloseHandle(h);
        if r.is_err() || len == 0 { return None }
        Some(String::from_utf16_lossy(&id[..(len as usize - 1).max(0)]))
    }
}

fn main() {
    unsafe {
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        let enumerator: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL).unwrap();
        let devices = enumerator.EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE).unwrap();
        println!("活动播放设备 {} 个", devices.GetCount().unwrap_or(0));
        for d in 0..devices.GetCount().unwrap_or(0) {
            let device = devices.Item(d).unwrap();
            println!("-- 设备 {d}");
            let manager: IAudioSessionManager2 = device.Activate(CLSCTX_ALL, None).unwrap();
            let sessions = manager.GetSessionEnumerator().unwrap();
            for s in 0..sessions.GetCount().unwrap_or(0) {
                let Ok(session) = sessions.GetSession(s) else { continue };
                let state = session.GetState().unwrap_or(AudioSessionStateExpired);
                let control: IAudioSessionControl2 = session.cast().unwrap();
                let pid = control.GetProcessId().unwrap_or(0);
                let vol = session.cast::<ISimpleAudioVolume>().map(|v| unsafe {
                    let level = v.GetMasterVolume().map(|f| (f * 100.0).round() as i32).unwrap_or(-1);
                    let mute = v.GetMute().map(|b| b.as_bool()).unwrap_or(false);
                    (level, mute)
                });
                let ident = control.GetSessionIdentifier().map(|p| p.to_string().unwrap_or_default()).unwrap_or_default();
                let peak = session.cast::<windows::Win32::Media::Audio::Endpoints::IAudioMeterInformation>()
                    .ok().and_then(|m| m.GetPeakValue().ok());
                println!(
                    "pid={pid:<6} 状态={state:?} 音量={vol:?} 峰值={peak:?}\n  映像={}\n  AUMID={:?}\n  标识={}",
                    image_name(pid), aumid(pid), ident
                );
            }
        }
    }
    sleep(Duration::from_millis(100));
}