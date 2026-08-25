# Shared Browser

Shared Browser 是一个 Chrome Manifest V3 扩展，用于在受控域名范围内切换和共享浏览器 Cookie 与 JavaScript 可见指纹。

扩展支持 WebDAV 远程同步和 `.sbn` Snapshot 离线交换。WebDAV 是可选配置：没有远程服务器时，仍可使用本地缓存、导入导出和手动切换环境。

## 功能

- 通过 WebDAV Fetch / Upload 浏览器指纹与 Cookie
- 将缓存中的外部环境 Apply 到当前浏览器
- 启用外部 Cookie 前自动 Backup，关闭后 Restore 原本环境
- 按域名白名单限制 Cookie 和指纹的作用范围
- 自动同步指纹，以及双向检查 Cookie 变化
- 导入、导出单文件 `.sbn` Snapshot
- 保存最近 300 条活动日志，便于检查 Fetch、Apply、Upload 和 Restore
- 支持无认证或 Basic Authentication WebDAV

## 工作方式

扩展中的浏览器环境分为三层：

| 层级 | 含义 |
| --- | --- |
| 当前环境 | 浏览器此刻实际生效的 Cookie 和页面可见指纹 |
| 本地缓存 | 最近一次 Fetch 或 Snapshot 导入得到的外部环境 |
| 远程环境 | WebDAV 中保存的共享指纹和 Cookie |

Popup 中的两个 Master switch 决定是否 Apply 外部环境：

- 未配置 WebDAV：打开开关时直接 Apply 本地缓存；缓存为空时不修改当前环境。
- 已配置 WebDAV：打开开关时先 Fetch/Sync 远程内容，再 Apply 更新后的缓存。
- “自动”开关只有在 WebDAV 已配置时才能打开。

### 浏览器指纹

“使用外部浏览器指纹”会把缓存指纹应用到白名单内已打开的页面。关闭后停止覆盖，页面恢复读取浏览器原始值。

自动模式会在白名单页面导航和后台轮询时重新 Fetch。手动 Upload 始终采集浏览器当前未被覆盖的实际指纹。

### Cookie

打开“使用外部 Cookie”时，扩展会先 Backup 当前白名单范围内的 Cookie，再 Apply 外部 Cookie。关闭时会清理共享环境并 Restore 启用前的 Backup。

自动模式会监听白名单范围内的 Cookie 变化并按需 Upload，同时在页面导航和后台轮询时执行远程检查。Cookie 按域名分别存放，避免不同域名之间相互覆盖。

## 安装

### 加载源码

1. 打开 `chrome://extensions`。
2. 启用“开发者模式”。
3. 点击“加载已解压的扩展程序”。
4. 选择仓库根目录。

修改代码后，需要在扩展管理页面点击“重新加载”。仅关闭再打开 Popup 不会更新后台 Service Worker。

### 加载构建产物

```bash
pnpm build
```

然后在 `chrome://extensions` 中加载 `dist/extension`。

## 配置

打开扩展设置页，配置全局作用范围，并按需填写 WebDAV：

- WebDAV 目录地址：可选；留空表示禁用远程功能。
- 用户名和密码：可选；均留空时不发送认证信息。
- 指纹文件路径：默认为 `fingerprint.json`。
- Cookie 子目录：默认为 `cookies`。
- 白名单文件路径：可选；用于单独上传或下载白名单文本。
- 自动检查间隔：最短 30 秒，实际调度受 Chrome 后台定时器限制。

WebDAV 目录需要具备 `GET`、`PUT`、`PROPFIND` 和 `MKCOL` 权限。建议使用 HTTPS 和权限受限的专用账号。

### 白名单语法

```text
.
!.internal.example.com
.example.com
account.example.org
```

| 规则 | 匹配范围 |
| --- | --- |
| `.` | 所有域名和 IP |
| `.example.com` | `example.com` 及其所有子域名 |
| `example.com` | 仅该域名 |
| `!rule` | 排除匹配项 |

规则按从上到下的顺序计算，后面的匹配结果会覆盖前面的结果。

## Snapshot

Popup 中的“导出”和“导入”会打开临时设置标签页执行 Snapshot 流程，操作完成或取消后自动关闭。

导出内容来自当前正在生效的浏览器环境，并经过全局白名单过滤。生成文件包含：

- 扩展版本
- 创建时间戳
- 操作系统与 CPU 架构
- 白名单范围内的 Cookie
- 当前生效的浏览器指纹

文件名格式：

```text
shared-browser.snapshot.<timestamp>.sbn
```

导入时会先显示来源、创建时间、扩展版本和 Cookie 数量，确认后把数据写入本地缓存。如果对应 Master switch 已开启，导入内容会立即 Apply。

### 文件结构

`.sbn` 是紧凑二进制文件，按顺序包含：

1. 8 字节 MAGIC：`SBENV001`
2. 8 字节大端 uint64 毫秒时间戳
3. 32 字节 unsigned JSON SHA-256
4. unsigned JSON 与“时间戳字节 SHA-256”循环异或后的数据流

解析时会验证 MAGIC、文件头与 JSON 内时间戳，以及 SHA-256 完整性；任一验证失败都会报告 Snapshot 签名校验失败。

> XOR 封装和无密钥 SHA-256 只用于格式识别与损坏检测，不提供加密或来源认证。Snapshot 可能包含登录凭据，请像保护 Cookie 一样妥善保管 `.sbn` 文件。

## 开发

项目不需要打包器，源码位于 `src/`，构建脚本会复制扩展文件并生成可加载目录。

```bash
pnpm test       # 运行测试
pnpm check      # 检查 Manifest 和项目结构
pnpm build      # 生成 dist/extension
pnpm build:zip  # 生成 ZIP 包
pnpm build:crx  # 生成签名 CRX
```

首次执行 `build:crx` 时可能生成 `shared-browser.pem`。该私钥决定扩展 ID，后续发布升级必须继续使用同一密钥，请单独备份且不要提交到仓库。

## 安全说明

- Cookie 可能包含有效登录会话。
- 白名单范围越大，扩展能够读取和替换的 Cookie 越多。
- WebDAV 凭据保存在 Chrome Sync Storage 中。
- 请仅连接可信服务器，并优先使用 HTTPS。
- 分享 Snapshot 前请确认其中允许携带的域名和环境信息。

## License

Copyright (c) Cnily03. All rights reserved.

Licensed under the [MIT](LICENSE) License.
