(function (root) {
  "use strict";

  const DEFAULTS = Object.freeze({
    webdavUrl: "",
    username: "",
    password: "",
    fingerprintFile: "fingerprint.json",
    cookieDirectory: "cookies",
    allowlistFile: "allowlist.txt",
    domainAllowlist: "",
    autoSyncIntervalSeconds: 60
  });

  const STATE_DEFAULTS = Object.freeze({
    fingerprintEnabled: false,
    fingerprintAuto: false,
    cookieEnabled: false,
    cookieAuto: false
  });

  function trimSlashes(value) {
    return String(value || "").replace(/^\/+|\/+$/g, "");
  }

  function joinUrl(base, ...parts) {
    const cleanBase = String(base || "").replace(/\/+$/g, "");
    const cleanParts = parts.map(trimSlashes).filter(Boolean).map((part) =>
      part.split("/").map(encodeURIComponent).join("/")
    );
    return [cleanBase, ...cleanParts].join("/");
  }

  function cookieFileName(urlString) {
    const url = new URL(urlString);
    const port = url.port ? `_${url.port}` : "";
    return `${url.hostname}${port}.json`;
  }

  function cookieKey(cookie) {
    return [cookie.domain, cookie.path || "/", cookie.name].join("\t");
  }

  function cookieSetDetails(cookie, targetStoreId) {
    const secure = Boolean(cookie.secure);
    const domain = String(cookie.domain || "").replace(/^\./, "");
    const path = cookie.path || "/";
    const details = {
      url: `${secure ? "https" : "http"}://${domain}${path}`,
      name: cookie.name,
      value: cookie.value,
      path,
      secure,
      httpOnly: Boolean(cookie.httpOnly)
    };
    if (cookie.domain && cookie.domain.startsWith(".")) details.domain = cookie.domain;
    if (cookie.expirationDate && cookie.expirationDate > Date.now() / 1000) details.expirationDate = cookie.expirationDate;
    if (cookie.sameSite && cookie.sameSite !== "unspecified") details.sameSite = cookie.sameSite;
    if (targetStoreId) details.storeId = targetStoreId;
    return details;
  }

  function parseDomainAllowlist(value) {
    return String(value || "").split(/[\n,]+/).map((item) => item.trim().toLowerCase())
      .filter((item) => item && !item.startsWith("#"));
  }

  function domainAllowed(domain, value) {
    const hostname = String(domain || "").toLowerCase().replace(/^\./, "").replace(/\.$/, "");
    return parseDomainAllowlist(value).some((rule) => {
      if (rule.startsWith(".")) {
        const suffix = rule.slice(1);
        return hostname === suffix || hostname.endsWith(`.${suffix}`);
      }
      return hostname === rule;
    });
  }

  function basicAuth(username, password) {
    if (!username && !password) return null;
    const bytes = new TextEncoder().encode(`${username || ""}:${password || ""}`);
    let binary = "";
    bytes.forEach((byte) => { binary += String.fromCharCode(byte); });
    return `Basic ${btoa(binary)}`;
  }

  root.SharedBrowser = { DEFAULTS, STATE_DEFAULTS, joinUrl, cookieFileName, cookieKey, cookieSetDetails, basicAuth, parseDomainAllowlist, domainAllowed };
})(typeof self !== "undefined" ? self : globalThis);
