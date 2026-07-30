# Shared Browser

Chrome Manifest V3 扩展，通过 WebDAV 在全局域名白名单内共享浏览器指纹配置和 Cookie。

## 工作方式

全局白名单同时约束两项功能：

- `.openai.com` 匹配 `openai.com` 及其所有子域名。
- `chatgpt.com` 只匹配该精确域名。
- 白名单外不应用指纹覆盖，也不会读取、写入或上载 Cookie。

扩展在本地保留指纹和 Cookie 缓存。关闭功能开关不会删除缓存，再次开启时会继续使用缓存。

### 浏览器指纹覆盖

- 开启：加载本地缓存；本地没有缓存时尝试从远程拉取一次。
- 关闭：停止覆盖，保留本地缓存。
- 从远程同步：远程指纹写入本地缓存；开关开启时立即应用到已打开的白名单页面。
- 向远程上载：读取浏览器未被覆盖的实际指纹，上载并同时写入本地缓存。开关开启时，该实际指纹会成为新的覆盖值。
- 自动：每次打开或刷新白名单页面时重新下载远程指纹。

普通扩展只能覆盖 JavaScript 可见的部分字段，不能真正改变 TLS、HTTP/2、操作系统字体或 Chrome 内核指纹。

### Cookie 全端共享

- 远程使用 `cookies/shared.json` 保存整个白名单范围的 Cookie，并带有 `updatedAt` 时间戳。
- 开启：先备份当前白名单 Cookie，再应用本地共享缓存；没有缓存时从远程拉取。
- 关闭：使用启用前的备份恢复白名单 Cookie，缓存继续保留。
- 修改白名单时，新增范围内的 Cookie 会加入备份；移除范围内的 Cookie 会从备份删除。
- 手动按钮对整个白名单同步，不依赖当前页面。
- 自动：白名单 Cookie 发生变化时上载；打开或刷新白名单页面时检查双向变化；停留在白名单页面期间按设置的分钟间隔检查远程版本。
- 自动下载只接受时间戳更新的远程数据，避免旧数据覆盖新数据。

## 本地安装

1. 打开 `chrome://extensions`，启用“开发者模式”。
2. 点击“加载已解压的扩展程序”，选择本仓库目录。
3. 打开扩展设置，填写 WebDAV 目录、全局白名单和自动检查间隔。

WebDAV 目录需要事先存在，账号需要具备 `GET`、`PUT`、`PROPFIND` 和 `MKCOL` 权限。建议使用 HTTPS 和权限受限的专用账号。

## 检查与构建

脚本使用 Node.js 标准库，无第三方 npm 依赖：

```bash
npm test
npm run check
npm run build:zip
npm run build:crx
```

Chrome 不在默认位置时：

```bash
CHROME_PATH=/path/to/chrome npm run build:crx
```

首次 CRX 构建会生成 `shared-browser.pem`。后续版本必须复用该私钥才能保持扩展 ID 不变。私钥和 `dist/` 已被 Git 忽略。

新版 Chrome 通常不允许网页直接安装自行分发的 CRX。企业环境可通过策略部署；普通用户建议加载解压目录或通过 Chrome Web Store 分发。
