import "./env.js";
import { execFileSync } from "node:child_process";
import { EnvHttpProxyAgent, setGlobalDispatcher, WebSocket } from "undici";

let installed = false;

/** 仅在未显式配置代理时沿用 Windows 当前启用的系统代理。 */
function loadSystemProxy(): void {
  if (
    process.platform !== "win32" ||
    process.env["POLYMARKET_SYSTEM_PROXY"] === "0" ||
    hasProxyConfigured()
  )
    return;
  try {
    const key =
      "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings";
    const enabled = execFileSync(
      "reg.exe",
      ["query", key, "/v", "ProxyEnable"],
      { encoding: "utf8", windowsHide: true, timeout: 2000 },
    );
    if (!/REG_DWORD\s+0x1\b/.test(enabled)) return;
    const output = execFileSync(
      "reg.exe",
      ["query", key, "/v", "ProxyServer"],
      { encoding: "utf8", windowsHide: true, timeout: 2000 },
    );
    const value = /REG_SZ\s+([^\r\n]+)/.exec(output)?.[1]?.trim();
    if (!value) return;
    const server = value.includes("=")
      ? /(?:^|;)https?=([^;]+)/.exec(value)?.[1]
      : value;
    if (!server) return;
    process.env["HTTPS_PROXY"] = server.includes("://")
      ? server
      : "http://" + server;
    process.env["HTTP_PROXY"] = process.env["HTTPS_PROXY"];
  } catch {
    // 系统代理不可读时保留直连行为。
  }
}

export function hasProxyConfigured(): boolean {
  return Boolean(
    process.env["HTTPS_PROXY"] ||
    process.env["https_proxy"] ||
    process.env["HTTP_PROXY"] ||
    process.env["http_proxy"],
  );
}

export function proxyDescription(): string | undefined {
  const raw =
    process.env["HTTPS_PROXY"] ||
    process.env["https_proxy"] ||
    process.env["HTTP_PROXY"] ||
    process.env["http_proxy"];
  if (!raw) return undefined;
  try {
    const url = new URL(raw);
    url.username = "";
    url.password = "";
    return url.toString();
  } catch {
    return "已配置";
  }
}

export function setupProxy(): boolean {
  if (installed) return hasProxyConfigured();
  loadSystemProxy();
  if (hasProxyConfigured()) {
    const existing = process.env["NO_PROXY"] || process.env["no_proxy"] || "";
    setGlobalDispatcher(
      new EnvHttpProxyAgent({
        noProxy: [existing, "127.0.0.1", "localhost", "[::1]"]
          .filter(Boolean)
          .join(","),
      }),
    );
    // SDK 的实时流和 REST 使用同一 dispatcher。
    globalThis.WebSocket = WebSocket as unknown as typeof globalThis.WebSocket;
  }
  installed = true;
  return hasProxyConfigured();
}
setupProxy();
