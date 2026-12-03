// Downloads the headless Chrome that HyperFrames renders with into vendor/chrome, once.
// The version is the one @hyperframes/engine pins (services/chromeHostCeiling.js), so renders match its tests.
// The app passes the binary to the producer as chromePath, so nothing is downloaded at run time.
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath} from 'node:url';
import {install, Browser, detectBrowserPlatform, computeExecutablePath} from '@puppeteer/browsers';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const CHROME_VERSION = Number(os.release().split('.')[0]) < 22 && process.platform === 'darwin' ? '150.0.7871.124' : '158.0.8127.88';
const cacheDir = path.join(root, 'vendor', 'chrome');

export const chromeBinary = () => computeExecutablePath({browser: Browser.CHROMEHEADLESSSHELL, buildId: CHROME_VERSION, cacheDir});

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const platform = detectBrowserPlatform();
  const r = await install({browser: Browser.CHROMEHEADLESSSHELL, buildId: CHROME_VERSION, cacheDir, platform});
  console.log(r.executablePath);
}
