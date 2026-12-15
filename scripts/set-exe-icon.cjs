/**
 * electron-builder afterPack hook: writes build/icon.ico into BillBharat.exe,
 * so the program, its taskbar button and the desktop shortcut show the BillBharat sign.
 * Done here because electron-builder's own icon step (signAndEditExecutable) downloads
 * a code-signing toolkit that needs Windows symlink rights many PCs do not grant.
 */
const fs = require("node:fs");
const path = require("node:path");
const rcedit = require("rcedit");

module.exports = async function setExeIcon(context) {
  if (context.electronPlatformName !== "win32") return;
  const serverDir = path.join(context.appOutDir, "resources", "server");
  const required = [
    path.join(serverDir, "server.js"),
    path.join(serverDir, ".next", "static"),
    path.join(serverDir, "node_modules", "next", "dist", "build", "output", "log.js"),
    path.join(serverDir, "node_modules", "node-sqlite3-wasm", "dist", "node-sqlite3-wasm.wasm")
  ];
  for (const p of required) {
    if (!fs.existsSync(p)) {
      throw new Error(`Incomplete server bundle (missing ${path.relative(context.appOutDir, p)}). Ensure no dev server touched .next during packaging and rerun npm run build.`);
    }
  }
  const exe = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.exe`);
  await rcedit(exe, { icon: path.join(context.packager.projectDir, "build", "icon.ico") });
  console.log(`icon set on ${path.basename(exe)}`);
};
