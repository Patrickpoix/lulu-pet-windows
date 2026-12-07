import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const defaultSyncUrl = process.argv[2] || "https://lulu.27181018.xyz";

const upstreamWeb = path.join(root, "upstream", "web");
const targetWeb = path.join(root, "web");
const overlayDir = path.join(root, "web-overlay");
const upstreamVersionFile = path.join(root, "upstream", "VERSION");

if (!fs.existsSync(upstreamWeb)) {
  console.error(`Missing ${upstreamWeb}. Clone upstream first.`);
  process.exit(1);
}

console.log("[1/5] Mirroring upstream/web -> web/ ...");
fs.rmSync(targetWeb, { recursive: true, force: true });
fs.cpSync(upstreamWeb, targetWeb, { recursive: true });

console.log("[2/5] Copying Tauri transparent overlay files ...");
fs.copyFileSync(
  path.join(overlayDir, "css", "tauri-transparent.css"),
  path.join(targetWeb, "css", "tauri-transparent.css")
);
fs.copyFileSync(
  path.join(overlayDir, "js", "tauri-bridge.js"),
  path.join(targetWeb, "js", "tauri-bridge.js")
);

console.log("[3/5] Patching web/index.html CSP & bridge hooks ...");
const indexPath = path.join(targetWeb, "index.html");
let indexHtml = fs.readFileSync(indexPath, "utf8");
indexHtml = indexHtml.replace(
  "https://*.firebaseio.com",
  `${defaultSyncUrl} https://*.27181018.xyz http://ipc.localhost ipc: https://*.firebaseio.com`
);
if (!indexHtml.includes("tauri-transparent.css")) {
  indexHtml = indexHtml.replace(
    '<link rel="stylesheet" href="css/minimal.css">',
    '<link rel="stylesheet" href="css/minimal.css">\n  <link rel="stylesheet" href="css/tauri-transparent.css">'
  );
}
if (!indexHtml.includes("tauri-bridge.js")) {
  indexHtml = indexHtml.replace(
    '<script type="module" src="js/app.js"></script>',
    '<script type="module" src="js/tauri-bridge.js"></script>\n  <script type="module" src="js/app.js"></script>'
  );
}
fs.writeFileSync(indexPath, indexHtml, "utf8");

console.log("[4/5] Patching web/js/core/config.js & setup.js ...");
const syncHost = new URL(defaultSyncUrl).host.replaceAll(".", "\\.");
const configPath = path.join(targetWeb, "js", "core", "config.js");
let configJs = fs.readFileSync(configPath, "utf8");
if (!configJs.includes("CUSTOM_SYNC")) {
  configJs = configJs.replace(
    /(const LOCAL = [^\r\n]+)/,
    `$1\nconst CUSTOM_SYNC = /^https:\\/\\/${syncHost}$/;`
  );
  configJs = configJs.replace(
    "if (FIREBASEIO.test(url) || REGIONAL.test(url))",
    "if (FIREBASEIO.test(url) || REGIONAL.test(url) || CUSTOM_SYNC.test(url))"
  );
  fs.writeFileSync(configPath, configJs, "utf8");
}

const staticTestPath = path.join(targetWeb, "tests", "static.test.mjs");
if (fs.existsSync(staticTestPath)) {
  let staticTest = fs.readFileSync(staticTestPath, "utf8");
  if (!staticTest.includes(syncHost)) {
    staticTest = staticTest.replace(
      "api\\.open-meteo\\.com|",
      `${syncHost}|api\\.open-meteo\\.com|`
    );
    fs.writeFileSync(staticTestPath, staticTest, "utf8");
  }
}

const setupPath = path.join(targetWeb, "js", "ui", "setup.js");
let setupJs = fs.readFileSync(setupPath, "utf8");
if (!setupJs.includes(defaultSyncUrl)) {
  setupJs = setupJs.replace(
    'placeholder: "https://<项目>.firebaseio.com", value: current?.databaseURL ?? ""',
    `placeholder: "${defaultSyncUrl}", value: current?.databaseURL ?? "${defaultSyncUrl}"`
  );
  fs.writeFileSync(setupPath, setupJs, "utf8");
}

const sheetsPath = path.join(targetWeb, "js", "ui", "sheets.js");
if (fs.existsSync(sheetsPath)) {
  let sheetsJs = fs.readFileSync(sheetsPath, "utf8");
  if (!sheetsJs.includes("__TAURI_INTERNALS__")) {
    sheetsJs = sheetsJs.replace(
      'export const isStandalone = () => matchMedia("(display-mode: standalone)").matches',
      'export const isStandalone = () => Boolean(globalThis.__TAURI_INTERNALS__ || globalThis.__TAURI__) || matchMedia("(display-mode: standalone)").matches'
    );
    fs.writeFileSync(sheetsPath, sheetsJs, "utf8");
  }
}

console.log("[5/5] Updating web/version.json & Tauri icon ...");
const ver = fs.existsSync(upstreamVersionFile)
  ? fs.readFileSync(upstreamVersionFile, "utf8").trim()
  : "0.21.3";
fs.writeFileSync(path.join(targetWeb, "version.json"), `${JSON.stringify({ version: `${ver}-win` })}\n`, "utf8");

const iconsDir = path.join(root, "src-tauri", "icons");
fs.mkdirSync(iconsDir, { recursive: true });
const srcIcon = path.join(targetWeb, "icons", "icon-512.png");
if (fs.existsSync(srcIcon)) {
  fs.copyFileSync(srcIcon, path.join(iconsDir, "icon.png"));
}

console.log(`Done! Synced upstream LuluPet v${ver} -> web/ (default sync: ${defaultSyncUrl})`);
