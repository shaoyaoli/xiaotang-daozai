# 本地插件：环境音

`local.ambient-sound/` 是本仓库自带的一个岛仔状态页插件（不随上游发布）。

- `plugin.json` / `main.js` / `cover.png`：插件本体，装进岛仔「设置 → 插件 → 开发者工具 → 安装本地插件」。
- `server/`：配套本机音频服务。
  - `ambient_server.py`：HTTP 接口（127.0.0.1:48765，`/state` `/set` `/master` `/play` `/stop`），调度与声卡输出。
  - `scape_host.js`：从 Wallpaper Engine 壁纸 `3829782620` 的 `soundscape.js` 抽出 `scapeEngine`，实时算 PCM 经 stdout 交给 Python。仓库不含任何壁纸代码副本，运行时读本地文件。
  - `start-ambient.vbs`：无窗口启动。
- `README.md`：完整说明、接口、限制。

声音引擎来自用户本机已授权的 Wallpaper Engine 创意工坊内容，仓库里只有调用代码，不分发素材。
