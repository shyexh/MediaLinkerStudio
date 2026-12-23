# MediaLinker Studio

给 **OpenList 挂载网盘 + Emby/Jellyfin** 场景用的 302 直连代理，带**可视化配置后台**。

原项目 `thsrite/MediaLinker` 是 Docker + Nginx(njs) 方案，配置要手写 `constant.js`（几百行 JS 源码）、改完还要重启容器，且依赖从 GitHub 拉取上游脚本。本项目把这些全部换掉，重新实现为一个独立、无需 nginx、无需外部依赖的 Node.js 程序。

## 和原项目的区别

| | 原 MediaLinker | MediaLinker Studio |
|---|---|---|
| 运行方式 | Docker 容器 + nginx + njs | 单个 Node 进程（也能 Docker） |
| 配置 | 手写 `constant.js` 源码 | 网页表单，改完即时生效 |
| 上游依赖 | 启动时 git clone 上游仓库 | 无，代码全在本项目 |
| 排错 | 看 nginx 日志猜 | 后台实时日志 + 连通性自检 + 302 模拟器 |
| 改错配置 | 手动改文件重启 | 自动备份，一键回滚 |
| 维护状态 | 已停更 | 代码自持，可自行修改 |

核心能力保留：Emby 播放请求 → 查入库路径 → 路径映射 → 问 OpenList 要 `raw_url` → **302 直连网盘**，外网播放流量不经过你的服务器；失败自动回源中转；支持 strm 文件、路径映射、路由规则、客户端规则、直链缓存。

---

## 一、快速启动

### 方式 1：Windows 本机（最简单，先试这个）

1. 安装 [Node.js](https://nodejs.org) LTS 版（18 或更高），一路下一步。
2. 双击 `start.bat`。
3. 两个地址要分清：

   | 用途 | 地址 | 打开后 |
   |---|---|---|
   | **看片 / Emby 界面** | `http://localhost:8091/` | Emby 网页版界面（和原来 8096 看到的一样） |
   | **改配置** | `http://localhost:8091/__admin` | MediaLinker Studio 可视化配置后台 |

   局域网内其他设备把 `localhost` 换成这台电脑的 IP，例如 `http://192.168.1.88:8091/`。
4. 关掉黑色窗口 = 停止服务。

> **8091 是完整的 Emby 入口**：网页界面、登录、海报、API 全部照常反代到 Emby，只有播放请求会被拦截并 302 到网盘直链。配置后台只是挂在 `/__admin` 上的一个附加页面。
>
> 打不开时先看：黑色窗口是否还开着（关掉窗口服务就停了）；`http://localhost:8091/__health` 能返回一行 JSON 就说明服务正常。

### 方式 2：群晖 / NAS Docker（推荐长期运行）

1. 把整个 `MediaLinkerStudio` 文件夹放到 NAS，例如 `/volume1/docker/medialinker-studio/`。
2. 在「Container Manager / Docker」里用 `docker-compose.yml` 建项目，或 SSH 执行：

   ```sh
   cd /volume1/docker/medialinker-studio
   docker compose up -d
   ```

3. 浏览器打开 `http://NAS的IP:8091/` 是 Emby 界面，`http://NAS的IP:8091/__admin` 是配置后台。

> compose 默认 `network_mode: host`，这样容器里填 `127.0.0.1:8096` 才能访问宿主机的 Emby。群晖/Linux 可用；Windows Docker Desktop 请改用 `ports` 映射并把内网地址写成宿主机 IP。

**容器里的「重启 / 关闭」按钮**：后台会自动识别运行环境并显示「Docker 容器」。

- 「重启」= 容器内进程重新加载配置并重新监听，约 1 秒，页面自动刷新。
- 「关闭」= 进程退出，但 compose 的 `restart: always` 会**立刻把容器重新拉起**，所以实际相当于重启一次，页面也会自动恢复。
- 想**真正停止**服务，只能在宿主机执行 `docker compose down`；重新启动用 `docker compose up -d`。
- 更新代码后重建镜像：在项目目录执行 `docker compose up -d --build`（配置和日志在 `./data` 卷里，不会丢）。

### 方式 3：compose 直接拉 GitHub 镜像（最省事，不用源码）

镜像由 GitHub Actions 自动从本仓库的 `Dockerfile` 构建，发布在 GitHub 镜像仓库（GHCR）：
`ghcr.io/shyexh/medialinker-studio:latest`。NAS 上**只要一个 compose 文件**，不用下载整个项目、不用本地构建。

1. 在 NAS 上建个空目录，把 `docker-compose.ghcr.yml` 放进去（也可以直接下载）：

   ```sh
   mkdir -p /volume1/docker/medialinker-studio && cd /volume1/docker/medialinker-studio
   curl -O https://raw.githubusercontent.com/shyexh/MediaLinkerStudio/master/docker-compose.ghcr.yml
   ```

   群晖「Container Manager」也可以直接导入这个 yml 建项目；**私有仓库的 raw 链接会 404**，这时在 GitHub 网页打开该文件、复制内容存成同名文件即可（分支是 `main` 的话把上面链接里的 `master` 换成 `main`）。
2. 启动：

   ```sh
   docker compose -f docker-compose.ghcr.yml up -d
   ```

3. 打开 `http://NAS的IP:8091/`（Emby 界面）、`http://NAS的IP:8091/__admin`（配置后台）。

**更新到最新版**（代码 push 后 Actions 会自动出新版镜像）：

```sh
docker compose -f docker-compose.ghcr.yml pull
docker compose -f docker-compose.ghcr.yml up -d
```

> 公开仓库的镜像可以直接拉，不需要登录。若提示 `denied` / `unauthorized`，到 GitHub 个人主页 → `Packages` → `medialinker-studio` → Package settings，把可见性改成 **Public**；私有仓库则需先 `docker login ghcr.io -u 你的用户名`（密码用 GitHub 的 Personal Access Token）。
>
> 「重启 / 关闭」按钮在容器里的表现与方式 2 相同，见上一节。

### 方式 4：命令行

```sh
node server.js
```

自定义配置目录：`ML_DATA_DIR=/你的目录 node server.js`。

---

## 二、首次配置（只要 4 项）

打开后台 → 左侧「基础连接」：

| 填什么 | 在哪找 |
|---|---|
| Emby 内网地址 | 一般是 `http://127.0.0.1:8096` |
| Emby API 密钥 | Emby 控制台 → 齿轮 → 高级 → API 密钥 → 新建 |
| OpenList 内网地址 | 一般是 `http://127.0.0.1:5244` |
| OpenList 令牌 | OpenList 后台 → 设置 → 其他 → 令牌 |

点右上角 **保存并生效**。然后到「自检与测试」点两个测试按钮，都显示绿色 ✓ 就通了。

### 接下来最关键的一步：换端口

把**外网/客户端访问 Emby 的地址端口**从 `8096` 改成 `8091`（本项目端口），例如：

- 原来：`https://emby.example.com` → 反代到 `8096`
- 改成：`https://emby.example.com` → 反代到 `8091`

路由器端口映射、DDNS、Nginx 反代、Emby 客户端里填的服务器地址，**都指向 8091**。
`8096` 只留给你自己内网用，不要再暴露到公网。播放请求经过 8091 时，程序才会 302 到网盘直链。

### 挂载根路径怎么填（最容易填错的地方）

进「302 行为」→「本地挂载根路径」，一行一个。

举例：OpenList 里电影在 `/阿里云/电影/阿凡达.mkv`，你用 rclone/CD2 把它挂到了本机 `/mnt/aliyun`，Emby 入库路径就是 `/mnt/aliyun/电影/阿凡达.mkv`。

- 挂载根路径填：`/mnt/aliyun`
- 程序去掉前缀后得到 `/电影/阿凡达.mkv`，正好是 OpenList 里的路径 → 换取直链成功。

如果去掉前缀后和 OpenList 里的路径对不上，去「路径映射」加一条替换规则（例：`/aliyun-01` → `/阿里云`）。
**后台的「302 直链模拟器」可以直接填一个入库路径试算，能看到最终直链，不用真去播放。**

---

### 如果你用的是 strm 文件（115 / 网盘库常见，重要）

strm 媒体库的配置和本地挂载不一样，按下面两处设置即可：

1. 「302 行为 → 本地挂载根路径」**留空**（对应原项目 `mediaMountPath = [""]`）。
2. 「客户端规则 → strm 链接跟随重定向」加一条：匹配「开头是」，值填
   `http://192. | http://172. | http://10. | http://127.`
   （对应原项目 `redirectStrmLastLinkRule` 的默认规则）。

原因：Emby 对 strm 媒体项返回的 `MediaSources[].Path` 不是 `.strm` 文件路径，而是 **strm 文件里面那一行链接**，通常是内网的 `http://192.168.x.x:5244/d/...`。这个地址外网根本访问不了，所以程序要先在服务端跟随一次 OpenList 的 `/d` 重定向，拿到 `cdnfhnfile.115cdn.net/...` 这样的真实网盘直链，再 302 给客户端。

配置正确时，后台实时日志会显示 `[302] → cdnfhnfile.115cdn.net [strm-link]`。

---

## 三、日常使用

- 左侧「实时日志」：播放一次，看 `入库路径` → `302 → 网盘域名` 这条链路，排错第一入口。
- 「自检与测试」：Emby / OpenList 连通性、302 模拟、清空缓存（改了网盘文件后播放还是旧链接时用）。
- 「备份与导入」：每次保存自动备份，可一键回滚；也能导出配置留档。
- 改「监听端口」后需要重启才生效，其他所有配置都是即时生效。

### 重启 / 关闭服务（Windows 本机部署）

后台右上角有「**重启**」「**关闭**」两个按钮，「运行状态」页里也有同样的按钮。后台会自动识别「本机 / Docker 容器」并显示对应提示；容器部署请看上面「方式 2」末尾的差异说明。

- **重启**：在当前进程内重新加载配置并重新监听，约 1 秒完成，页面会自动刷新；播放会短暂中断约 1 秒。改完「监听端口 / 监听网卡」后点它即可，不用去关黑色窗口。
- **关闭**：真正停止服务进程，外网播放立即中断，**无法再从网页启动**。需要重新使用时，到这台 Windows 上双击 `start.bat`（或直接关掉黑色窗口也是同样的效果）。
- 两个按钮都有二次确认；接口受管理密码保护，并要求带确认标记，避免误触。
- 如果重启后页面一直没恢复，等几秒手动刷新；仍不行就双击 `start.bat` 重新启动。

---

## 四、从旧版 constant.js 迁移

后台 →「备份与导入」→ 把原来的 `constant.js` 全文粘贴进去 → 点「解析并填入表单」。

能自动识别：`embyHost`、`embyApiKey`、`alistAddr`、`alistToken`、`alistPublicAddr`、`mediaMountPath`、`redirectCheckEnable`、`fallbackUseOriginal`、`alistSignExpireTime`、`transcodeConfig.enable`、`strHead.lanIp`、`routeCacheConfig.enable`，以及未注释的简单 `mediaPathMapping` / `routeRule` 规则。

解析结果会先填进表单（**不会自动保存**），核对后点「保存并生效」即可。复杂的分组规则、正则、码率条件等需要按新界面的「路由规则」重新搭一遍。

### 原配置 → 新界面位置对照

| 原 constant.js | 新界面位置 |
|---|---|
| `embyHost` / `embyApiKey` / `alistAddr` / `alistToken` | 基础连接 |
| `mediaMountPath` | 302 行为 → 本地挂载根路径 |
| `mediaPathMapping` / `alistRawUrlMapping` | 路径映射 |
| `routeRule` | 路由规则 |
| `clientSelfAlistRule` / `redirectStrmLastLinkRule` / `strHead.lanIp` | 客户端规则 |
| `routeCacheConfig` | 缓存与性能 |
| `redirectCheckEnable` / `fallbackUseOriginal` / `transcodeConfig` / `streamConfig` | 302 行为 |
| `alistSignEnable` / `alistSignExpireTime` | 302 行为 → 签名相关 |

---

## 五、安全提醒

1. **管理后台不要直接暴露公网**。如果必须公网访问，去「系统与安全」设置管理后台密码，并在反代上给 `/__admin` 加一层 HTTPS。
2. 播放入口 `8091` 建议套一层 HTTPS 反代（域名 + 证书），原项目的 SSL 自动申请功能本版不提供，用你现有的反代/证书即可。
3. API 密钥、OpenList 令牌只存在本机 `data/settings.json`，不会外发。

---

## 六、常见问题

**Q：播放还是走服务器流量，没 302？**
看「实时日志」，一般是：① 客户端还连着 8096；② 挂载根路径填错，路径不在前缀内；③ OpenList 该驱动不支持直链。用「302 直链模拟器」验证。

**Q：提示「OpenList 未返回直链」？**
在 OpenList 里对该存储开启「WebDAV / 直链」相关设置，部分驱动（如 115、阿里云盘）需要登录或签名；也可在「302 行为」打开签名开关。

**Q：strm 文件怎么支持？**
默认已开启。程序会尝试从 OpenList 的 `/d` 路径读取 strm 内容，读不到再读本地文件。strm 里是 `/电影/xxx.mkv` 相对路径时，勾选「strm 相对路径转 OpenList 直链」。

**Q：Infuse 拖进度条异常 / 115 直链问题？**
到「客户端规则」加一条「客户端自取直链」：判断依据 `网盘直链`、包含 `115.com`、转发地址填 OpenList 公网地址。对应原 `clientSelfAlistRule`。

**Q：Emby 提示「当前没有兼容的流 / Playback failure: servererror」？**
先看「实时日志」：正常情况下应是 `302 → 网盘域名`（如 `cdnfhnfile.115cdn.net`）。如果出现 `302 → 192.168.x.x`（OpenList 内网地址），说明 OpenList 那次没返回网盘直链，而旧版本会把这个内网地址缓存下来，后续重试一直失败、播放器跨域取流就报 `servererror`。
处理：① 「自检与测试」点「清空缓存」；② 重新播放一次。新版本已加固：跟随重定向失败时不会缓存脏链接，也不会把内网地址交给客户端，而是按「302 行为 → 失败时回源原始地址」自动降级；跟随过程也支持 HEAD 失败用 GET 兜底、多级跳转。
若日志是 `302 → 网盘域名` 但仍播放失败，则属于网盘直链本身的防盗链问题（115 直链从本机 curl 测常见 403），可尝试「客户端规则 → 客户端自取直链」。

**Q：网页版播放报「当前没有兼容的流 / Playback failure: network」？**
302 已经正确指向网盘直链，但浏览器自己去取那个跨域直链仍会失败，实测两个原因：
- 各家网盘 CDN 都不返回 `Access-Control-Allow-Origin`，Emby 网页版播放器跨域取流会被浏览器拦下；
- **115 网盘更特殊**：直链签名与 `User-Agent` 绑定，实测带任意 UA 都返回 `403 invalid signature`，只有完全不带 UA 才能取到流，而浏览器必然带 UA。

这两个在「302 直连」模式下无解（浏览器是直连网盘域名的），所以新增 **「302 行为 → 浏览器兼容模式」**：由本程序以无 UA 代取直链流，再同源转发给浏览器。选项：`关闭`（默认，纯 302 直连）/ `仅 115 网盘代取` / `全部网盘代取（网页版推荐）`。开启后播放请求返回 206 并带 `Access-Control-Allow-Origin: *`，日志显示 `[stream] → 网盘域名 (代取直链)`。
**代价**：播放流量经过运行本程序的这台机器，不再是纯直连（但不经过 Emby 服务器）。用 Emby 客户端 App、Infuse 等不受此限制的场景，保持「关闭」即可走纯 302 直连省带宽。

**Q：天翼云盘能播，115 的播不了？**
先看内容编码：115 库常见 4K HEVC / EAC3 的 mkv，Chrome 等浏览器不支持，Emby 网页版会改成请求 `master.m3u8` 走服务端转码。旧版本把这类 HLS 播放列表/分片误判成「播放流」，把 mkv 二进制当播放列表返回，播放器必然失败；现已修正为回源给 Emby 处理（日志标记为 `proxied`，响应是 `#EXTM3U` 开头的文本）。
要注意：Emby 转码时由**媒体服务器自己**去读 strm 里的网盘链接，115 直链的 UA 签名限制可能导致 ffmpeg 取流失败，此时网页版仍播不了。这类 HEVC/EAC3 原盘建议用 **Emby 客户端 App、Infuse、PotPlayer** 等支持 HEVC 硬解的播放器（这些场景可把「浏览器兼容模式」关掉，走纯 302 直连最省带宽）。H.264/AAC 的 mp4 则网页版可直接播。

**Q：改了配置要重启吗？**
除「监听端口」「监听网卡」外都不用，保存即生效。只有改这两项时才点右上角「重启」，约 1 秒自动恢复。

**Q：点了「关闭」之后怎么再启动？**
关闭是真正停止进程，网页上无法再启动。到这台 Windows 上双击 `start.bat` 即可，配置和日志都不会丢。

---

## 七、项目结构

```
MediaLinkerStudio/
├── server.js              入口
├── src/
│   ├── config.js          配置蓝图(SCHEMA)、读写、热重载、备份、constant.js 导入
│   ├── proxy.js           反代 + 302 核心
│   ├── rules.js            路径映射 / 路由规则引擎
│   ├── emby.js            Emby API 与路径缓存
│   ├── openlist.js         OpenList 直链获取
│   ├── admin.js            管理后台 API
│   ├── service.js          重启 / 关闭服务控制
│   └── logger.js           日志与 SSE
├── public/                可视化界面（无外部依赖，离线可用）
├── data/                  运行时生成：settings.json / backups / logs
├── start.bat / start.sh   一键启动
├── .github/workflows/docker-publish.yml   push 后自动构建并发布 GHCR 镜像
└── Dockerfile / docker-compose.yml / docker-compose.ghcr.yml
```

零 npm 依赖，只用 Node.js 内置模块。本项目以 **MIT** 许可证发布（见 `LICENSE`），可自由修改和分发；`data/` 已由 `.gitignore` 排除，不会把密钥和日志提交上去。原项目思路感谢 chen3861229、bpking1、thsrite（原 MediaLinker 同为 MIT）。

### 自测

```sh
node tests/e2e.js
```

会在本机临时启动模拟 Emby 与模拟 OpenList，跑 15 项断言（302 直连、路径映射、缓存、规则屏蔽、中文直链编码、后台鉴权等），用完自动清理，**不会影响你的正式配置**。后期改代码后跑一次即可确认没改坏。

### 提交到 GitHub（维护者备忘）

首次上传（GitHub 网页端先建一个**空仓库**，不要勾选 Add a README / .gitignore / license）：

```sh
git init
git config user.name "你的GitHub用户名"
git config user.email "你的GitHub注册邮箱"
git add .
git status            # 确认列表里没有 data/ 目录
git commit -m "Initial commit"
git branch -M main
git remote add origin https://github.com/你的用户名/仓库名.git
git push -u origin main
```

以后改完代码：

```sh
git add . && git commit -m "说明这次改了什么" && git push
```

`data/`（含密钥、令牌、后台密码、日志）已在 `.gitignore` 中排除，clone 到别处后需在配置后台重新填写一次连接信息。

**镜像自动发布**：每次 push 到 `main` / `master`（或打 `v*` 标签、在 Actions 页手动运行）都会触发 `.github/workflows/docker-publish.yml`，自动构建 `linux/amd64` + `linux/arm64` 两个平台的镜像并推送到 `ghcr.io/shyexh/medialinker-studio`，标签 `latest`、版本号、`sha-短提交号` 三种都有。到仓库顶部的 `Actions` 页可看构建进度，到个人主页 `Packages` 可管理镜像。首次 push 后约 3~8 分钟出第一个镜像，之后 compose 就能拉到了。
