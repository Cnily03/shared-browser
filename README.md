# Shared Browser

Chrome Manifest V3 扩展，通过 WebDAV 手动同步常见浏览器指纹字段和当前站点 Cookie。

## 功能

- 配置 WebDAV 地址、Basic Auth 用户名和密码。
- 上传当前页面检测到的指纹；下载远程指纹并覆盖常见 JavaScript API。
- 按当前站点分别上传或下载 Cookie。
- Cookie 域名白名单强制控制上传和写入范围。`.openai.com` 匹配该域名及其所有子域，`chatgpt.com` 仅匹配精确域名。
- 所有同步均为手动触发，不在后台自动上传数据。

## 本地安装

1. 打开 `chrome://extensions` 并启用“开发者模式”。
2. 点击“加载已解压的扩展程序”，选择本仓库目录。
3. 打开扩展设置，填写 WebDAV 目录和 Cookie 白名单。

WebDAV 目标目录需要事先存在，账号需要具备 `GET`、`PUT`、`PROPFIND`、`MKCOL` 权限。Cookie 文件保存在 `cookies/<当前主机>.json`。

## 构建

构建脚本使用 Node.js 标准库，无需安装 npm 依赖。先运行检查和测试：

```powershell
npm test
npm run check
```

构建可供“加载已解压扩展”或其他商店流程使用的 ZIP：

```powershell
npm run build:zip
```

使用本机 Chrome 构建签名 CRX：

```powershell
npm run build:crx
# Chrome 不在默认位置时（PowerShell）：
$env:CHROME_PATH = "D:\Apps\Chrome\chrome.exe"
npm run build:crx
# Bash：CHROME_PATH=/path/to/chrome npm run build:crx
```

首次构建会在仓库根目录生成 `shared-browser.pem`，后续构建自动复用，以保持扩展 ID 不变。该私钥已被 Git 忽略，必须单独安全备份。产物位于 `dist/`。

> 新版 Chrome 通常不允许网页直接安装自行分发的 CRX。企业策略环境可部署 CRX；普通用户建议加载解压目录或通过 Chrome Web Store 分发。

## 安全与能力边界

- Cookie 常包含会话凭据，请只使用 HTTPS WebDAV、专用低权限账号及可信服务器。
- 密码保存在 Chrome 的扩展同步存储中，不是硬件密钥库。
- 下载 Cookie 时会再次逐条检查 Cookie Domain；远程文件中的非白名单条目不会写入。
- 普通扩展只能覆盖 JavaScript 可见的部分指纹字段，不能真正改变 TLS/HTTP2 指纹、操作系统字体、Chrome 内核特征等。页面在扩展应用覆盖之前执行的极早期检测也可能看到原值。
