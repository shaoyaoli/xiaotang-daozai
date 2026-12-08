# 岛仔「环境音」插件（壁纸原声版）

6 路音源（雨 / 溪流 / 风 / 海浪 / 炉火 / 布朗噪声）+ 主音量 + 播放暂停，在岛仔的状态详情页里用自绘画布显示，点一下开关就用。

**声音来源**：不再是程序合成的噪声，而是直接调用你那张 Wallpaper Engine 壁纸（Still，workshop 3829782620）自带的 `soundscape.js` 里的 `scapeEngine`，在 Node 里实时算 PCM，再经声卡输出。也就是你在壁纸「环境音」胶囊里听到的那一套建模声（雨滴落玻璃 / 水洼、van den Doel 气泡模型、Farnell 火焰三要素等），一字未改。

## 结构



```
H:\AmbientAudio\
├─ ambient_server.py     本机音频服务（127.0.0.1:48765，HTTP 接口不变）
├─ scape_host.js         从 soundscape.js 抽 scapeEngine，实时输出 PCM 到 stdout
├─ start-ambient.vbs     无窗口启动服务的脚本
├─ runtime\node.exe      内置 Node 22 运行时（不装系统 Node 也能跑）
├─ lib\                  numpy / sounddevice 依赖（pip --target 安装）
└─ plugin\               岛仔插件包（已装进岛仔，enabled）
   ├─ plugin.json        清单（status.page + status.canvas + action + timer + storage）
   ├─ main.js            画布绘制、点击动作、回写请求
   └─ cover.png          集市封面 1280×720
```

## 声音从哪来（重要）



* 壁纸里**没有音频文件**：`soundscape.js` 头注释写着 "There are no recordings: each sound is modelled on how it happens"，全部是 Web Audio 实时建模。

* 所以 "取原声" 的唯一办法就是把它的引擎跑起来。`scape_host.js` 启动时读取你本地那份 `soundscape.js`，用括号配对把 `scapeEngine(sr)` 整段函数抠出来 eval，喂 48000 Hz、每块 480 帧，输出交错 float32 PCM。

* 程序**不复制、不分发**壁纸的任何代码或素材，每次运行都现读现用；换壁纸 / 改文件后重启服务即可生效。

* 想换音色：壁纸的「环境音」胶囊里每个音源还有自己的滑杆（强度 / 距离 / 雨滴密度等），工程师可以在这套 `tune` 参数上继续做，接口是 `{"tune":{...}}`（`scape_host.js` 已支持）。

## 一、启动本机服务

双击 `start-ambient.vbs`（已在「启动」文件夹放了快捷方式，登录时自动起）。

验证：浏览器或 PowerShell 打开 `http://127.0.0.1:48765/state`，能看到 JSON 就说明好了。

手动控制：



```
Invoke-RestMethod http://127.0.0.1:48765/state
Invoke-RestMethod http://127.0.0.1:48765/set -Method Post -ContentType application/json -Body '{"id":"rain","on":true}'
Invoke-RestMethod http://127.0.0.1:48765/master -Method Post -ContentType application/json -Body '{"gain":0.6}'
Invoke-RestMethod http://127.0.0.1:48765/play -Method Post -ContentType application/json -Body '{"playing":false}'
Invoke-RestMethod http://127.0.0.1:48765/stop -Method Post
```

接口：`/state`（GET）、`/set` `{id,on?,gain?}`、`/master` `{gain}`、`/play` `{playing}`、`/stop`。

只监听 127.0.0.1，不接受外部连接。

## 二、装进岛仔（已完成）

当前状态：插件已安装并启用（`%APPDATA%\Daozai\local-plugins\local-local.ambient-sound.json`，`enabled=true`），loopback 授权已勾，数据源 `http://127.0.0.1:48765/state`，写入键 `set` `/set`、`master` `/master`、`play` `/play`。

要重装或搬到别的机器时：



1. 打开岛仔 → 设置 → 插件 → 已安装 → 底部「开发者工具」

2. 点「安装本地插件…」，选 `H:\AmbientAudio\plugin\plugin.json`

3. 回「已安装」，把「环境音」开关打开（默认是关的）

4. 点插件下方的「授权数据源」，本机地址填 `http://127.0.0.1:48765/state` 并保存

* 读：GET /state；写：POST /set、/master、/play（清单已声明）

1. 页面管理 → 状态详情，确认「环境音」页已开启；展开岛仔切到这一页即可

如果没有出现授权入口，先确认服务已启动、端口没被占用。

## 三、限制与说明



* **音色就是壁纸的音色**，不是你上次听到的合成版；如果还觉得某一路太响 / 太闷，先用壁纸胶囊里的滑杆找准，再把参数搬进 `tune`。

* **别和壁纸同时播**：如果 Wallpaper Engine 那边也在放同一套环境音，会听到两层（相位错开）。用岛仔时就停掉壁纸胶囊里的播放。

* **音量只能 ±10% 一档**：岛仔画布的交互目前只支持点击（`hit.action`），没有拖动条事件。想要连续音量，可以在插件设置里加数字输入框走 `/master`。

* 服务依赖 `soundscape.js` 存在：壁纸被取消订阅或改名，服务会启动失败并在 `/engine` 里报错。

* 每 15 秒自动刷新一次状态；点按钮会立刻写一次服务端，回执后会重画。

* 服务没启动时，页面会显示「本机服务未连接」。

* 卸载插件不影响服务；不想要开机自启就删掉「启动」文件夹里的 `环境音服务.lnk`。