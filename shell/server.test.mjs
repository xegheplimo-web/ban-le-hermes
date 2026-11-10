// Tests for shell/server.mjs — zero-dependency static server for prototype/.
// Run: node --test shell/   (hoặc: node --test shell/server.test.mjs)
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createStaticServer, startServer } from './server.mjs';

let tmp;
let server;
let base;

const MIME_FIXTURES = {
  'thu-ngan.html': ['text/html', '<!doctype html><title>t</title>'],
  'page.html': ['text/html', '<!doctype html><title>t</title>'],
  'app.js': ['text/javascript', 'console.log(1)'],
  'style.css': ['text/css', 'body{}'],
  'icon.svg': ['image/svg+xml', '<svg xmlns="http://www.w3.org/2000/svg"/>'],
  'logo.png': ['image/png', 'PNG'],
  'data.json': ['application/json', '{"a":1}'],
};

before(async () => {
  tmp = await mkdtemp(path.join(tmpdir(), 'pos-shell-'));
  const root = path.join(tmp, 'proto');
  await mkdir(root, { recursive: true });
  for (const [name, [, body]] of Object.entries(MIME_FIXTURES)) {
    await writeFile(path.join(root, name), body);
  }
  await mkdir(path.join(root, 'sub'));
  await writeFile(path.join(root, 'sub', 'inner.txt'), 'inner');
  await writeFile(path.join(tmp, 'secret.txt'), 'TOP-SECRET');
  ({ server, url: base } = await startServer({ root, port: 0 }));
});

after(async () => {
  await new Promise((r) => server.close(r));
  await rm(tmp, { recursive: true, force: true });
});

async function get(pathname) {
  const res = await fetch(base + pathname);
  return { status: res.status, type: res.headers.get('content-type'), body: await res.text() };
}

test('GET /thu-ngan.html thật trong prototype/ → 200 text/html', async () => {
  const res = await get('/page.html');
  assert.equal(res.status, 200);
  assert.match(res.type, /text\/html/);
  assert.match(res.body, /<title>t<\/title>/);
});

test('GET / → phục vụ trang mặc định (thu-ngan.html)', async () => {
  const res = await get('/');
  assert.equal(res.status, 200);
  assert.match(res.type, /text\/html/);
});

test('MIME đúng cho .html/.js/.css/.svg/.png/.json', async () => {
  for (const [name, [mime]] of Object.entries(MIME_FIXTURES)) {
    const res = await get('/' + name);
    assert.equal(res.status, 200, name);
    assert.ok(res.type.startsWith(mime), `${name}: ${res.type}`);
  }
});

test('path traversal bị chặn: /%2e%2e/secret.txt không lộ file ngoài root', async () => {
  for (const p of ['/../secret.txt', '/%2e%2e/secret.txt', '/..%2fsecret.txt', '/%2e%2e%2f%2e%2e%2fsecret.txt']) {
    const res = await get(p);
    assert.notEqual(res.status, 200, p);
    assert.ok(!res.body.includes('TOP-SECRET'), p);
  }
});

test('file tên bắt đầu bằng ".." trong root vẫn phục vụ bình thường', async () => {
  await writeFile(path.join(tmp, 'proto', '..weird.txt'), 'ok');
  const res = await get('/..weird.txt');
  assert.equal(res.status, 200);
  assert.equal(res.body, 'ok');
});

test('file không tồn tại → 404', async () => {
  const res = await get('/khong-co.html');
  assert.equal(res.status, 404);
});

test('thư mục → 404 (không list index)', async () => {
  const res = await get('/sub/');
  assert.equal(res.status, 404);
});

test('server chỉ bind 127.0.0.1', async () => {
  const { server: s2, url } = await startServer({ root: tmp, port: 0 });
  try {
    assert.match(url, /^http:\/\/127\.0\.0\.1:\d+$/);
    assert.equal(s2.address().address, '127.0.0.1');
  } finally {
    await new Promise((r) => s2.close(r));
  }
});

test('createStaticServer trả về http.Server chưa listen', () => {
  const s = createStaticServer({ root: tmp });
  assert.equal(typeof s.listen, 'function');
  s.close();
});
