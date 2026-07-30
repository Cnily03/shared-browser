# Shared Browser

Chrome Manifest V3 扩展，通过 WebDAV 在全局域名白名单内共享浏览器指纹配置和 Cookie。

## 工作方式

全局白名单同时约束两项功能：

- `.openai.com` 匹配 `openai.com` 及其所有子域名。
- `chatgpt.com` 只匹配该精确域名。
- `.` 匹配所有域名和 IP 地址。
- 以 `!` 开头表示排除，例如 `!.openai.com`。规则从上到下依次执行，后面的匹配会覆盖前面的结果，因此可以先使用 `.` 包含全部范围，再逐项排除，也可以在排除后重新包含更精确的域名。
- 白名单外不会 Apply 指纹，也不会 Fetch、Apply 或 Upload Cookie。

扩展在本地保留指纹和 Cookie 缓存。关闭功能开关不会删除缓存，再次开启时会继续使用缓存。
弹窗会分别显示最近一次成功 Fetch 和 Upload 的时间。底部的“指纹已就绪”和“Cookie 已就绪”可点击清空对应缓存；清空缓存不会立即改动当前页面或浏览器 Cookie。
Popup 标题栏的指纹图标可采集并复制当前浏览器未被覆盖的实际指纹 JSON，操作不受指纹总开关状态影响。采集期间按钮会被禁用，复制成功后切换为绿色勾选图标并持续 1.5 秒。
Popup 与 Options 中处于绿色成功或自动状态的控件在 hover 时继续使用绿色交互色，不会退回默认的灰色或蓝色状态。

设置页包含本次浏览器启动期间的英文活动日志，按 `Time / Level / Mode / Operation / Domains / Reason / Details` 分列展示。`Reason` 会说明 Popup 按钮、导航提交、定时轮询、Cookie change 事件、缓存缺失或 Options 操作等具体触发原因。日志最多保留 300 条，浏览器重新启动时自动清空，也可在设置页手动刷新或清空。
日志的 `Domains` 只显示实际发生数据变化的 Cookie Domain。Scheduled Fetch 发现变化时同样显示变化 Domain，没有发现变化时显示 `—`；指纹这种全局对象和未命中远程文件时也显示 `—`。Cookie Upload 仅列出最终检测为有变化或远程缺失的 Domain，Cookie Fetch 仅列出内容真正变化的 Domain。最后一列命名为 `Details`，Cookie Fetch / Upload 会显示 `Added / Removed / Updated` 数量。
远程读取统一称为 `Fetch`，写入页面或 Cookie Store 称为 `Apply`，远程写入称为 `Upload`；Fetch 后立即 Apply 的操作显示为 `Fetch & Apply`。Cookie 原状态保存称为 `Backup`，恢复原状态称为 `Restore`。总开关不单独记录 switch 日志，而是记录它实际触发的 Apply、Backup、Restore 或 Fetch & Apply，并在 Reason 中注明开关原因。Options 页的“测试连接”位于 WebDAV 标题栏右上角，“保存设置”位于 Activity Log 上方，Activity Log 为页面最后一个区块。
这些英文术语仅用于活动日志；Popup 和 Options 的操作按钮及状态消息保持中文。“使用并共享远程 Cookie”与自动选项同时开启时，Popup 会显示“作用域内的配置会话将被共享”警告。点击底部缓存状态时不会弹出 Alert：第一次点击会在原位显示“清理指纹缓存”或“清理 Cookie 缓存”，3 秒内再次点击才会执行清理。
Popup 与 Options 的操作中、成功和错误提示统一由 Toast 管理类维护，并显示为页面顶部的悬浮提示框；提示支持自动消失和手动关闭，不再占用表单或 Popup 内容区的固定位置。
Toast 消失时会先淡出并轻微上移，再平滑收起自身高度与间距，之后才移除节点，因此提示本身和后续提示的移动都是连续的。
进行中的状态不使用 Toast：WebDAV 等远程操作在对应按钮的图标位置显示转圈加载状态，本地操作由于耗时很短，仅在执行期间禁用对应控件。Toast 只用于显示操作结果和错误。

### 使用远程浏览器指纹

- 开启：加载本地缓存；本地没有缓存时尝试从远程拉取一次。
- 关闭：停止所有自动下载和指纹覆盖，保留本地缓存。“始终采用远程”即使处于开启状态也不会工作。
- Fetch：远程指纹写入本地缓存；开关开启时立即 Apply 到已打开的白名单页面，此时称为 `Fetch & Apply`。
- Upload：读取浏览器未被覆盖的实际指纹，Upload 并同时写入本地缓存。开关开启时，该实际指纹会成为新的覆盖值。
- 指纹快照使用 schema 3，包含 FingerprintJS 会读取的主要 JavaScript 可见信号：Navigator 与 UA-CH、插件与 MIME、屏幕/方向/DPR、时区与 Locale、媒体查询、存储与触摸能力、`fonts` 已安装字体列表及测量尺寸、`fontPreferences` 的 7 组字体预设宽度、Canvas 文本/几何输出、WebGL 参数/扩展/着色器精度，以及 OfflineAudioContext 渲染值。采集期间会临时恢复原始 API，完成后重新应用覆盖，避免把当前被覆盖的值误当作实际指纹上传。
- 页面通过全局 `FingerprintJS.load().get()` 使用 FingerprintJS 时，扩展会保存完整的 `visitorId`、`components`、版本和置信度结果，并在白名单页面返回远程结果；因此两个设备在同一 FingerprintJS 版本和全局 API 调用方式下会得到相同的 FingerprintJS 结果。旧版 schema 1/2 指纹文件仍可读取。
- 字体检测 iframe 的拦截器会从页面启动阶段常驻，并在首次检测需要时等待远程指纹状态就绪，因此 `fonts` 不会因为 FingerprintJS 早于异步缓存 Apply 而使用本机字体集合。
- 应用远程指纹时，顶层 `fonts` 与 FingerprintJS `components.fonts.value` 会统一为两者的交集；从任一列表删除字体都会使其不再被远程指纹声明或底层字体测量数据重新判定为存在，并会据此重算 `visitorId`。
- 始终采用远程：每次打开或刷新白名单页面，以及到达统一自动检查间隔时重新 Fetch 远程指纹。该选项已开启时，打开总开关会立即 Fetch 一次；在总开关已开启时再打开该选项，也会立即 Fetch。指纹 Upload 始终需要手动触发。
- 总开关和“始终采用远程”同时开启时，界面以绿色开关和下载按钮在线指示点表示自动下载正在工作。
- 总开关关闭时，两个手动按钮仍可 Fetch 或 Upload，但不会对页面 Apply 指纹覆盖。

普通扩展只能覆盖 JavaScript 可见的信号，不能真正改变 IP、TLS、HTTP/2、操作系统字体文件或 Chrome 内核。页面若将 FingerprintJS 作为 ESM/打包模块私有导入而不经过全局 `FingerprintJS` API，扩展只能依靠底层信号覆盖，不能承诺第三方修改版或未来版本的每个组件都完全一致。

### 使用并共享远程 Cookie

- 远程按 Cookie 自身的 Domain 分文件保存，例如 `auth.openai.com.json` 和 `.openai.com.json`。每个文件拥有独立的 `updatedAt` 时间戳。
- Fetch 时先读取 WebDAV Cookie 目录的文件列表，再只下载当前全局白名单能够匹配的域名文件；不同设备可以使用不同白名单而无需下载完整 Cookie 集合。
- 开启：先把当前白名单 Cookie 完整保存为本地备份，再清空浏览器中的全部白名单 Cookie，最后 Apply 本地共享缓存；没有共享缓存时，清空后从远程 Fetch。这样本地状态与远程共享状态始终是两份彼此独立的数据。
- 关闭：先清空浏览器中的全部白名单 Cookie，再使用启用前的本地备份完整恢复；空备份也会保持白名单范围为空。恢复完成后停止所有自动 Fetch、Upload 和 Apply，共享缓存继续保留。
- 修改白名单时，新增范围内的 Cookie 会加入备份；移除范围内的 Cookie 会从备份删除。
- 手动 Fetch / Upload 对整个白名单工作，不依赖当前页面。
- 自动：白名单 Cookie 发生变化时自动 Upload；打开或刷新白名单页面时检查 Fetch / Upload；停留在白名单页面期间按设置的秒数间隔检查远程版本。Fetch 后立即写入浏览器时称为 `Fetch & Apply`。自动选项已开启时，打开总开关会立即执行一次远程 Fetch / Upload 检查；在总开关已开启时再打开自动选项，也会立即检查一次。
- 总开关和“自动”同时开启时，Fetch 与 Upload 按钮都会显示绿色在线指示点。
- 自动下载只接受时间戳更新的远程数据，避免旧数据覆盖新数据。
- 自动 Upload 只更新实际发生变化的 Domain 文件，避免一个域名的 Cookie 变化覆盖其他域名的较新数据。
- 总开关关闭时，两个手动按钮仍可读取或更新缓存，但不会建立备份，也不会向浏览器写入共享 Cookie。
- Fetch 设备不会复用 Upload 设备的 Chrome Cookie Store ID，而是 Apply 到本机默认 Cookie Store。每条写入都会检查 Chrome 的返回结果。
- Cookie 枚举通常会按白名单中的每个正向基础域名调用 Chrome Cookie API，再按照顺序规则严格过滤和去重；排除规则不会被误用为 Cookie 查询域名。使用 `.` 时会枚举当前 Cookie Store 的全部 Cookie，再应用后续排除或重新包含规则。例如 `.bilibili.com` 会主动查询 `bilibili.com` 范围，以包含 `.bilibili.com` 域上的 `SESSDATA` 等 Cookie。下载写入后还会重新读取并校验名称和值。
- Upload 会先识别当前浏览器窗口所属的 Cookie Store，并同时使用带前导点和不带前导点的 Domain 查询形式。例如 `.bilibili.com` 会分别查询 `.bilibili.com` 与 `bilibili.com`，结果合并后覆盖整个白名单范围，而不是只读取当前页面。Fetch & Apply 时也会明确写入本机当前 Cookie Store。

## 本地安装

1. 打开 `chrome://extensions`，启用“开发者模式”。
2. 点击“加载已解压的扩展程序”，选择本仓库目录。
3. 打开扩展设置，填写 WebDAV 目录、全局白名单和自动检查间隔（秒，最短 30 秒）。该间隔同时作用于指纹和 Cookie 自动轮询。
4. WebDAV 设置中的“白名单文件路径”为可选项，默认是 `allowlist.txt`。填写路径后，可通过“全局作用范围”标题右侧的上传、下载图标将当前白名单写入 WebDAV，或读取远程文本到编辑框；下载失败不会改动当前编辑内容，下载成功后仍需点击“保存设置”才会生效。

白名单上传和下载使用共享的 WebDAV 消息类型，并兼容旧版本消息名称。活动日志中的 Operation 分别显示为 `Allowlist Upload` 和 `Allowlist Fetch`；其他未预先映射的内部消息也会转换为带空格的英文短语，不会直接显示驼峰标识。

WebDAV 目录需要事先存在，账号需要具备 `GET`、`PUT`、`PROPFIND` 和 `MKCOL` 权限。建议使用 HTTPS 和权限受限的专用账号。
“测试连接”只测试当前表单中的地址和凭据，不会自动保存设置。测试期间按钮不可点击并显示转圈图标；成功时显示绿色勾号 3 秒，失败时显示红色叉号 1 秒并保留错误消息。

## 检查与构建

脚本使用 Node.js 标准库，无第三方 npm 依赖：

```bash
pnpm test
pnpm check

# 生成 dist/extension 解压目录
pnpm build

# 在 dist/extension 基础上额外生成 CRX 或 ZIP
pnpm build --crx
pnpm build --zip
```

每次构建只刷新 `dist/extension`，不会清空整个 `dist` 目录，因此已有的 CRX、ZIP 和其他构建产物会保留。`--crx` 与 `--zip` 也可以同时使用。

Chrome 不在默认位置时：

```bash
CHROME_PATH=/path/to/chrome pnpm build --crx
```

首次 CRX 构建会生成 `shared-browser.pem`。后续版本必须复用该私钥才能保持扩展 ID 不变。私钥和 `dist/` 已被 Git 忽略。

新版 Chrome 通常不允许网页直接安装自行分发的 CRX。企业环境可通过策略部署；普通用户建议加载解压目录或通过 Chrome Web Store 分发。
