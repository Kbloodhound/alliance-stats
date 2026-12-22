/** 시험용으로 빌드하고 브라우저 시험을 동시에 돌린다. 에뮬레이터가 켜져 있어야 한다: npm run test:e2e */
import { spawn } from 'node:child_process';
import { build } from 'vite';

await build({ mode: 'emulator', logLevel: 'warn', build: { outDir: 'dist-e2e', emptyOutDir: true } });
const jobs = [['flow.mjs'], ['edges.mjs'], ['access.mjs'], ['season.mjs'], ['sizes.mjs', '0'], ['sizes.mjs', '1'], ['sizes.mjs', '200'], ['sizes.mjs', '600']];
const codes = await Promise.all(jobs.map(([file, ...args]) => new Promise((ok) => {
  const child = spawn(process.execPath, [`tests/e2e/${file}`, ...args]);
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });
  child.on('close', (code) => { console.log(`\n== ${file} ${args}\n${out}`); ok(code); });
})));
console.log(codes.some(Boolean) ? '\n실패한 시험이 있습니다.' : '\n브라우저 시험을 모두 통과했습니다.');
process.exitCode = codes.some(Boolean) ? 1 : 0;
