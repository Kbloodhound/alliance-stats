/** 브라우저 시험 도구. 에뮬레이터와 이 컴퓨터의 Edge(또는 Chrome)를 쓴다. 실제 Firebase에는 연결하지 않는다. */
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { gzipSync } from 'node:zlib';
import { chromium } from 'playwright-core';
import { runnerImport } from 'vite';

export const EMULATOR = process.env.EMULATOR ?? '127.0.0.1:8080';
const DOCS = `http://${EMULATOR}/v1/projects/demo-alliance/databases/(default)/documents`;
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css' };

/** GitHub Pages처럼 /alliance-stats/ 아래에서만 파일을 준다. */
export async function serve(dir, port = 0) {
  const server = createServer(async (req, res) => {
    const path = new URL(req.url, 'http://x').pathname;
    if (!path.startsWith('/alliance-stats/')) { res.writeHead(404).end(); return; }
    const file = normalize(path.slice('/alliance-stats/'.length) || 'index.html');
    try {
      const body = await readFile(join(dir, file));
      res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' }).end(body);
    } catch { res.writeHead(404).end(); }
  });
  await new Promise((ok) => server.listen(port, '127.0.0.1', ok));
  return { url: `http://127.0.0.1:${server.address().port}/alliance-stats/`, close: () => server.close() };
}

export const newRoom = () => Array.from({ length: 40 }, () => 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789'[Math.floor(Math.random() * 56)]).join('');
/** 주인이 콘솔에서 하는 일(방 문서 만들기)을 대신한다. */
export async function makeRoom(key = newRoom()) {
  const r = await fetch(`${DOCS}/rooms?documentId=${key}`, { method: 'POST', headers: { Authorization: 'Bearer owner', 'content-type': 'application/json' }, body: JSON.stringify({ fields: { made: { stringValue: 'yes' } } }) });
  if (!r.ok) throw new Error(`방을 만들지 못함 ${r.status}`);
  return key;
}
export async function commit(writes) {
  const r = await fetch(`${DOCS}:commit`, { method: 'POST', headers: { Authorization: 'Bearer owner', 'content-type': 'application/json' }, body: JSON.stringify({ writes }) });
  if (!r.ok) throw new Error(`${r.status} ${(await r.text()).slice(0, 300)}`);
}
export async function removeRoom(key) {
  await fetch(`${DOCS}/rooms/${key}`, { method: 'DELETE', headers: { Authorization: 'Bearer owner' } });
}

export async function launch() {
  for (const channel of ['msedge', 'chrome']) {
    try { return await chromium.launch({ channel }); } catch { /* 다음 */ }
  }
  throw new Error('Edge나 Chrome이 필요합니다.');
}
export const WIDE = { viewport: { width: 1280, height: 860 } };
export const PHONE = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };

/** 콘솔 오류와 바깥 요청을 모은다. */
export async function open(browser, url, options = WIDE) {
  const context = await browser.newContext({ locale: 'ko-KR', acceptDownloads: true, ...options });
  const page = await context.newPage(), problems = [], hosts = new Set();
  page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') problems.push(m.text()); });
  page.on('pageerror', (e) => problems.push(String(e)));
  page.on('request', (r) => { if (/^https?:/.test(r.url())) hosts.add(new URL(r.url()).host); });
  await page.goto(url);
  return { context, page, problems, hosts };
}
export function check(ok, what) {
  console.log(`${ok ? '  ok ' : 'FAIL '} ${what}`);
  if (!ok) process.exitCode = 1;
}

// ------------------------------------------------------------ 합성 자료
export const { demoCsv, simulate, simulateSeasons, PLANTED } = (await runnerImport('./src/core/demo.ts', { configFile: false, logLevel: 'error' })).module;
const p2 = (x) => String(x).padStart(2, '0');
export const stampOf = (t) => new Date(t).toISOString().replace(/\D/g, '').slice(0, 14);
export function fileName(t) {
  const d = new Date(t);
  return `동맹 통계${d.getUTCFullYear()}年${p2(d.getUTCMonth() + 1)}月${p2(d.getUTCDate())}日${p2(d.getUTCHours())}时${p2(d.getUTCMinutes())}分${p2(d.getUTCSeconds())}秒.csv`;
}
/** 한국 시각 기준 20분 전에 끝나는 자료 count개 */
export function demoFiles(count, { members = 200, days = Math.ceil(count / 9) + 2 } = {}) {
  const end = Math.floor((Date.now() + 9 * 3600_000) / 1000) * 1000 - 20 * 60_000;
  return simulate({ days, members, end }).snapshots.slice(-count).map(({ t, sheet }) => ({ t, name: fileName(t), mimeType: 'text/csv', buffer: Buffer.from(demoCsv(sheet)) }));
}
/** 지난 시즌 파일 30개와, 총량이 0부터 다시 시작한 새 시즌 파일 12개 */
export function seasonFiles(members = 60) {
  const { snapshots, marks } = simulateSeasons(Math.floor((Date.now() + 9 * 3600_000) / 1000) * 1000 - 20 * 60_000, members);
  const pack = (list) => list.map(({ t, sheet }) => ({ t, name: fileName(t), mimeType: 'text/csv', buffer: Buffer.from(demoCsv(sheet)) }));
  return { old: pack(snapshots.filter((s) => s.t <= marks[0].end).slice(-30)), now: pack(snapshots.filter((s) => s.t > marks[0].end).slice(0, 12)) };
}
/** 설정 문서를 저장소에 바로 쓰고 읽는다(시즌을 모르는 옛 화면이 한 일을 흉내 낸다). */
export const writeSettings = (key, json) => commit([{ update: { name: `projects/demo-alliance/databases/(default)/documents/rooms/${key}/meta/settings`, fields: { json: { stringValue: json }, rev: { timestampValue: new Date().toISOString() } } } }]);
export async function readSettings(key) {
  const r = await fetch(`${DOCS}/rooms/${key}/meta/settings`, { headers: { Authorization: 'Bearer owner' } });
  return JSON.parse((await r.json()).fields.json.stringValue);
}
/** 많은 자료를 미리 넣어 둔다(에뮬레이터의 관리자 권한). 문서 모양은 사이트가 쓰는 것과 같다. */
export async function seed(key, files) {
  const base = `projects/demo-alliance/databases/(default)/documents/rooms/${key}`;
  const writes = files.map((f, i) => {
    const t = stampOf(f.t), hash = createHash('sha256').update(f.buffer).digest('hex'), id = `${t}_${hash.slice(0, 16)}`;
    const rev = new Date(Date.now() - 3600_000 - (files.length - i) * 120_000).toISOString();
    return [
      { update: { name: `${base}/files/${id}`, fields: { t: { stringValue: t }, h: { stringValue: hash }, n: { integerValue: String(f.buffer.toString().trim().split('\n').length - 1) }, f: { stringValue: f.name },
        gz: { bytesValue: gzipSync(f.buffer, { level: 9 }).toString('base64') }, on: { booleanValue: true }, up: { timestampValue: rev }, rev: { timestampValue: rev } } } },
      { update: { name: `${base}/locks/${t}`, fields: { id: { stringValue: id } } } },
    ];
  });
  for (let i = 0; i < writes.length; i += 100) await commit(writes.slice(i, i + 100).flat());
}

export const tab = (page, name) => page.locator('nav button', { hasText: name }).click();
export const ready = (page) => page.getByText('● 연결됨').waitFor({ timeout: 60_000 });
export async function uploadFiles(page, files) {
  await page.getByTestId('file').first().setInputFiles(files.map(({ name, mimeType, buffer }) => ({ name, mimeType: mimeType ?? 'text/csv', buffer })));
}
export const closeDialog = (page) => page.getByRole('dialog').getByRole('button', { name: '확인', exact: true }).click();
export const wide = (page) => page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
/** 시험 하나를 돌리고 정리한다. */
export async function main(work) {
  const site = await serve(process.env.SITE_DIR ?? 'dist-e2e'), browser = await launch();
  try { await work({ url: site.url, browser }); } catch (e) { check(false, String(e.stack ?? e).slice(0, 1500)); } finally { await browser.close(); site.close(); }
}
