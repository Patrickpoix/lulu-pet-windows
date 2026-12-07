# LuluPet Windows (Tauri 2 + Cloudflare 兼容同步后端)

基于 [richardzhuang0412/LuluPet](https://github.com/richardzhuang0412/LuluPet) `web/` 纯静态前端构建的 Windows 11 原生透明桌宠壳子，以及兼容原版 Firebase Realtime Database REST + SSE 协议的 Cloudflare Workers + Durable Objects 私有同步后端。

## 目录结构

- `cloudflare/`：Cloudflare Workers + SQLite Durable Objects 同步服务（`https://lulu.27181018.xyz`），100% 兼容 LuluPet 的 `/pairs/<code>/<path>.json` REST + SSE 协议（同时也支持 iPhone/iPad 网页版 PWA）。
- `web/`：由 `scripts/sync-upstream.ps1` 从 `upstream/web` 同步生成，并叠加了 Windows 透明窗口桥接与自定义后端域名支持。
- `web-overlay/`：透明窗口样式与 Tauri 2 桥接脚本（在同步上游时自动叠加，不污染上游代码）。
- `src-tauri/`：Tauri 2 Windows 原生薄壳（无边框真透明窗口、像素级鼠标穿透、置顶、系统托盘、全局快捷键 `Ctrl+Alt+L` / `Ctrl+Alt+M`、避开 YASB 顶栏的全屏自动隐藏、开机自启与内置自动更新）。
- `.github/workflows/release-windows.yml`：GitHub Actions `windows-latest` 云端自动构建 `.exe` 安装包并生成 Tauri Updater 清单。

## 常用命令

```powershell
# 1. 从上游 LuluPet 同步 web/ 前端与素材（上游更新后运行）
node .\scripts\sync-upstream.mjs

# 2. 运行同步后端协议测试
node --test .\cloudflare\test\protocol.test.mjs

# 3. 运行网页版核心单测
node --test "web/tests/**/*.test.mjs"

# 4. 部署 Cloudflare 同步后端（首次需 cd cloudflare && npm install）
cd cloudflare
npx wrangler deploy
```

## 版权说明

代码部分遵循 MIT 协议；「水豚噜噜 / 噜妹」角色形象与动图素材版权归原作者所有，仅限个人非商业使用。
