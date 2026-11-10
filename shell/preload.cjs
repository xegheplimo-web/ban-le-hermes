// preload.cjs — bề mặt tối thiểu lộ ra window.__POS__ qua contextBridge.
// CJS (không phải .mjs): renderer sandbox=true chỉ nạp preload CommonJS.
// contextIsolation=true + nodeIntegration=false → page không chạm Node trực tiếp.
const { contextBridge } = require('electron');

const arg = process.argv.find((a) => a.startsWith('--pos-app-version='));
const version = arg ? arg.slice('--pos-app-version='.length) : 'unknown';

contextBridge.exposeInMainWorld('__POS__', {
  version,
  ping: () => 'pong',
});
