// Ad-hoc sign the whole app after packaging. Without a Developer ID, electron-builder leaves only the linker's
// signature on the main binary (no sealed resources), and Gatekeeper on another Mac then calls the app "damaged".
const {execFileSync} = require('node:child_process');
const path = require('node:path');

exports.default = async function afterPack(ctx) {
  if (ctx.electronPlatformName !== 'darwin') return;
  const app = path.join(ctx.appOutDir, `${ctx.packager.appInfo.productFilename}.app`);
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', app], {stdio: 'inherit'});
  execFileSync('codesign', ['--verify', '--deep', '--strict', app], {stdio: 'inherit'});
};
