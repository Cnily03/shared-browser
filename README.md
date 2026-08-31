# Shared Browser

Shared Browser is a Chrome Manifest V3 extension for switching and sharing browser cookies and JavaScript-visible fingerprints within a controlled domain scope.

The extension supports remote synchronization through WebDAV and offline exchange through `.sbn` snapshots. WebDAV is optional: local caches, snapshot import/export, and manual environment switching remain available without a remote server.

## Features

- Fetch and upload browser fingerprints and cookies through WebDAV
- Apply cached external environments to the current browser
- Back up the current cookie environment before enabling external cookies, then restore it when disabled
- Restrict cookie and fingerprint access with a global domain allowlist
- Automatically synchronize fingerprints and check cookie changes bidirectionally
- Import and export single-file `.sbn` snapshots
- Retain up to 300 activity log entries for fetch, apply, upload, and restore operations
- Support unauthenticated WebDAV and HTTP Basic Authentication

## How it works

Shared Browser uses three environment layers:

| Layer | Meaning |
| --- | --- |
| Current environment | Cookies and page-visible fingerprint currently active in the browser |
| Local cache | External environment obtained by the latest fetch or snapshot import |
| Remote environment | Shared fingerprint and cookies stored on WebDAV |

The two master switches in the popup control whether the external environment is applied:

- Without WebDAV, enabling a master switch applies the existing local cache. An empty cache leaves the current environment unchanged.
- With WebDAV configured, enabling a master switch fetches the remote environment before applying the updated cache.
- Automatic mode can only be enabled when WebDAV is configured.

### Browser fingerprint

Enabling **Use external browser fingerprint** applies the cached fingerprint to open pages within the allowlist. Disabling it stops the override so pages can read the browser's original values again.

Automatic mode fetches the fingerprint again during navigation within the allowlist and during background polling. A manual upload always captures the browser's actual, non-overridden fingerprint.

### Cookies

Enabling **Use external cookies** first backs up the current cookies within the allowlist, then applies the external cookie environment. Disabling it clears the shared environment and restores the backup created when the feature was enabled.

Automatic mode watches cookies within the allowlist and uploads changes when necessary. It also performs remote checks during navigation and background polling. Cookies are stored separately by domain to avoid unrelated domains overwriting one another.

## Installation

### Load the source directory

1. Open `chrome://extensions`.
2. Enable **Developer mode**.
3. Select **Load unpacked**.
4. Choose the repository root.

After changing the source, use **Reload** on the extensions page. Closing and reopening the popup does not reload the background service worker.

### Load a build

```bash
pnpm build
```

Then load `dist/extension` from `chrome://extensions`.

## Configuration

Open the extension settings, configure the global scope, and optionally provide WebDAV settings:

- **WebDAV directory URL:** optional; leave blank to disable remote features.
- **Username and password:** optional; leave both blank for unauthenticated access.
- **Fingerprint file path:** defaults to `fingerprint.json`.
- **Cookie subdirectory:** defaults to `cookies`.
- **Allowlist file path:** optional; used to upload or download the allowlist as a separate text file.
- **Automatic check interval:** at least 30 seconds; actual scheduling is subject to Chrome background timer limits.

The WebDAV directory must permit `GET`, `PUT`, `PROPFIND`, and `MKCOL`. Use HTTPS and a restricted account whenever possible.

### Allowlist syntax

```text
.
!.internal.example.com
.example.com
account.example.org
```

| Rule | Scope |
| --- | --- |
| `.` | All domains and IP addresses |
| `.example.com` | `example.com` and all its subdomains |
| `example.com` | The exact domain only |
| `!rule` | Exclude matching entries |

Rules are evaluated from top to bottom. A later matching rule overrides an earlier one.

## Snapshots

The popup's **Export** and **Import** actions open a temporary settings tab to complete the snapshot workflow. The tab closes automatically when the operation finishes or is canceled.

Exports capture the browser environment currently in effect after filtering it through the global allowlist. A snapshot contains:

- Extension version
- Creation timestamp
- Operating system and CPU architecture
- Cookies within the allowlist
- Currently active browser fingerprint

File names use this format:

```text
shared-browser.snapshot.<timestamp>.sbn
```

Before importing, the extension displays the source platform, creation time, extension version, and cookie count. After confirmation, the data is stored in the local cache. If a corresponding master switch is enabled, the imported data is applied immediately.

### File structure

An `.sbn` snapshot is a compact binary file containing, in order:

1. 8-byte magic value: `SBENV001`
2. 8-byte big-endian unsigned 64-bit millisecond timestamp
3. 32-byte SHA-256 digest of the unsigned JSON
4. The unsigned JSON XORed repeatedly with the SHA-256 digest of the timestamp bytes

The parser verifies the magic value, the timestamp in both the header and JSON, and the SHA-256 digest. Any mismatch is reported as a snapshot signature verification failure.

> The XOR encoding and unkeyed SHA-256 digest provide format identification and corruption detection only. They do not provide encryption or source authentication. Snapshots may contain login credentials; protect `.sbn` files as carefully as cookies.

## Development

The project does not require a bundler. Source files live in `src/`, and the build script copies the extension into a loadable output directory.

```bash
pnpm test       # Run tests
pnpm check      # Validate the manifest and project structure
pnpm build      # Generate dist/extension
pnpm build:zip  # Generate a ZIP package
pnpm build:crx  # Generate a signed CRX
```

The first `build:crx` run may generate `shared-browser.pem`. This private key determines the extension ID and must be reused for future releases. Back it up separately and never commit it.

## Security

- Cookies may contain active login sessions.
- A broader allowlist lets the extension read and replace more cookies.
- WebDAV credentials are stored in Chrome Sync Storage.
- Connect only to trusted servers and prefer HTTPS.
- Review the permitted domains and environment data before sharing a snapshot.

## License

Copyright (c) Cnily03. All rights reserved.

Licensed under the [MIT](LICENSE) License.
