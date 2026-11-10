// main.mjs — Electron main process: khởi động static server rồi mở BrowserWindow
// hiển thị prototype/thu-ngan.html. Zero runtime deps ngoài electron (devDep).
//
//   npm run app          → cửa sổ tương tác, in POS_URL để E2E dùng
//   npm run app:verify   → chạy kiểm chứng tự động (DOM ids, console, screenshot), rồi thoát
//   POS_PORT=4810 ...    → ghim port; POS_SHOT=<path> → đổi nơi lưu ảnh verify
import { app, BrowserWindow } from 'electron';
import { readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer, DEFAULT_DOC } from './server.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const TITLE = 'Thu ngân — Hermes POS';
const VERIFY = process.argv.includes('verify');
const SHOT_PATH = process.env.POS_SHOT || path.join(ROOT, '.orchestrator', 'artifacts', 'T-004-window.png');
const APP_VERSION = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;

const consoleLog = [];
const goneLog = [];
const failLog = [];
let pageUrl = '';

// Chạy TRONG renderer qua executeJavaScript — phải tự chứa, không closure.
// Mô phỏng đúng đường người dùng: click chip mẫu → mở modal tiền mặt → đóng → mở modal "cách khác".
async function verifyInPage() {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const $ = (s) => document.querySelector(s);
  const count = (s) => document.querySelectorAll(s).length;
  const out = { ids: {}, steps: {}, bridge: null };
  const set = (k) => { out.ids[k] = count('#' + k); };
  for (const id of ['scan', 'cartBody', 'subtotal', 'due']) set(id);
  out.steps.initial = {
    cartRows: count('#cartBody tr'),
    subtotal: $('#subtotal') ? $('#subtotal').textContent : null,
    due: $('#due') ? $('#due').textContent : null,
  };
  const chip = $('[data-sample="8930000000011"]');
  if (chip) chip.click();
  await sleep(250);
  out.steps.afterScan = {
    cartRows: count('#cartBody tr'),
    subtotal: $('#subtotal') ? $('#subtotal').textContent : null,
    due: $('#due') ? $('#due').textContent : null,
  };
  $('[data-act="cash"]')?.click();
  await sleep(250);
  set('cashOk');
  out.steps.cashModal = {
    dialogOpen: count('#modalRoot .dialog') === 1,
    title: $('#modalRoot h2') ? $('#modalRoot h2').textContent : null,
  };
  $('#modalRoot [data-x="cancel"]')?.click();
  await sleep(200);
  $('[data-act="other"]')?.click();
  await sleep(250);
  set('slip');
  out.steps.otherModal = {
    dialogOpen: count('#modalRoot .dialog') === 1,
    title: $('#modalRoot h2') ? $('#modalRoot h2').textContent : null,
  };
  $('#modalRoot [data-x="cancel"]')?.click();
  await sleep(200);
  try {
    out.bridge = window.__POS__ ? await window.__POS__.ping() : 'MISSING';
    out.bridgeVersion = window.__POS__ ? window.__POS__.version : null;
  } catch (e) {
    out.bridge = 'ERR:' + (e && e.message ? e.message : e);
  }
  out.title = document.title;
  out.url = location.href;
  return out;
}

function onConsoleMessage(...args) {
  const evt = args[0] || {};
  let { level, message, lineNumber: line, sourceId: source } = evt;
  const second = args[1];
  if (message === undefined && second && typeof second === 'object') {
    ({ level, message, lineNumber: line, sourceId: source } = second);
  }
  if (message === undefined) {
    [level, message, line, source] = [args[1], args[2], args[3], args[4]];
  }
  if (typeof level === 'number') level = ['verbose', 'info', 'warning', 'error'][level] ?? String(level);
  consoleLog.push({ level: level ?? 'unknown', message: String(message ?? ''), line: line ?? null, source: source ?? null });
}

async function doVerify(win) {
  const page = await win.webContents.executeJavaScript(`(${verifyInPage.toString()})()`);
  await new Promise((r) => setTimeout(r, 400));
  const img = await win.webContents.capturePage();
  await mkdir(path.dirname(SHOT_PATH), { recursive: true });
  await writeFile(SHOT_PATH, img.toPNG());
  console.log('VERIFY_RESULT=' + JSON.stringify({
    url: pageUrl, shot: SHOT_PATH, page, windowTitle: win.getTitle(),
    windowSize: win.getSize(), console: consoleLog, renderProcessGone: goneLog, didFailLoad: failLog,
  }));
}

app.whenReady().then(async () => {
  try {
    const started = await startServer();
    pageUrl = `${started.url}/${DEFAULT_DOC}`;
  } catch (e) {
    console.error('POS_URL=ERROR ' + (e && e.message ? e.message : e));
    app.exit(1);
    return;
  }
  console.log(`POS_URL=${pageUrl}`);

  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    title: TITLE,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      additionalArguments: [`--pos-app-version=${APP_VERSION}`],
    },
  });

  win.webContents.on('console-message', onConsoleMessage);
  win.webContents.on('render-process-gone', (e, details) => {
    goneLog.push({ reason: details.reason, exitCode: details.exitCode });
  });
  win.webContents.on('did-fail-load', (e, code, desc, url) => {
    failLog.push({ code, desc, url });
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  // <title> của trang sẽ ghi đè title khởi tạo → ép lại sau mỗi lần trang đổi title.
  win.webContents.on('page-title-updated', () => win.setTitle(TITLE));
  win.webContents.on('did-finish-load', () => win.setTitle(TITLE));

  try {
    await win.loadURL(pageUrl);
  } catch (e) {
    failLog.push({ loadURLError: String(e && e.message ? e.message : e) });
  }

  if (VERIFY) {
    try {
      await doVerify(win);
    } catch (e) {
      console.log('VERIFY_RESULT=' + JSON.stringify({ url: pageUrl, error: String(e && e.stack || e), console: consoleLog, renderProcessGone: goneLog, didFailLoad: failLog }));
    }
    app.quit();
  }
});

app.on('window-all-closed', () => app.quit());
