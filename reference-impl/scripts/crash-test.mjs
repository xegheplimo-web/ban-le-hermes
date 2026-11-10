#!/usr/bin/env node
// Chạy test/crash.test.ts với CRASH_ROUNDS tùy chọn, cross-platform.
// Thay cho cú pháp `CRASH_ROUNDS=30 node ...` — cmd.exe/PowerShell không hiểu
// cú pháp gán biến kiểu POSIX đó trong npm script.
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const raw = process.env.CRASH_ROUNDS;
let rounds = 8;
if (raw !== undefined && raw !== '') {
  rounds = Number(raw);
  if (!Number.isInteger(rounds) || rounds < 1) {
    console.error(`CRASH_ROUNDS không hợp lệ: ${JSON.stringify(raw)} (cần số nguyên dương)`);
    process.exit(2);
  }
}

const res = spawnSync(
  process.execPath,
  ['--disable-warning=ExperimentalWarning', '--test', 'test/crash.test.ts'],
  { cwd: root, stdio: 'inherit', env: { ...process.env, CRASH_ROUNDS: String(rounds) } },
);
if (res.error) {
  console.error(res.error);
  process.exit(1);
}
process.exit(res.status ?? 1);
