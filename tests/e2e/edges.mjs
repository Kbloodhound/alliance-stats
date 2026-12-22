/** 잘못된 파일, 겹치는 파일, 동시에 올리기, 끊긴 인터넷, 키보드와 끌기 */
import { check, closeDialog, demoFiles, fileName, main, makeRoom, open, ready, seed, tab, uploadFiles } from './lib.mjs';

await main(async ({ url, browser }) => {
  const key = await makeRoom(), files = demoFiles(12, { members: 60 }), link = `${url}#r=${key}`;
  await seed(key, files.slice(0, 10));
  const [a, b] = await Promise.all([open(browser, link), open(browser, link)]);
  await Promise.all([ready(a.page), ready(b.page)]);
  const count = (page, n) => page.getByText(`모두 ${n}개`).waitFor({ timeout: 15_000 });
  await count(a.page, 10);
  const dialog = a.page.getByRole('dialog'), again = files[10], text = again.buffer.toString();

  // 좋은 파일과 나쁜 파일을 함께
  const broken = Buffer.from(text.replace(/\n(.*?), (.*?), (.*?), (\d+), /, '\n$1, $2, $3, 엉터리, '));
  await uploadFiles(a.page, [again, { name: fileName(files[11].t), buffer: broken }, { name: '사진.csv', buffer: Buffer.from([0xff, 0xd8, 0xff, 0]) }]);
  await dialog.getByText('올리지 못한 파일 2개').waitFor();
  check(/2행 '동맹 공헌 랭킹' 열/.test(await dialog.innerText()), '무엇이 문제인지 행과 열로 알려준다');
  await closeDialog(a.page);
  await count(a.page, 11);
  check(true, '나쁜 파일은 저장하지 않고 좋은 파일은 저장한다');

  // 같은 파일, 같은 시각의 다른 파일
  await uploadFiles(a.page, [again]);
  await dialog.getByText('이미 있어서 건너뛰었어요').waitFor();
  await closeDialog(a.page);
  const other = Buffer.from(text.split('\n').filter((_, i) => i !== 3).join('\n'));
  await uploadFiles(a.page, [{ name: again.name, buffer: other }]);
  await dialog.getByText('먼저 있던 자료를 그대로 두었어요').waitFor();
  await closeDialog(a.page);
  await count(a.page, 11);
  check(true, '겹치는 파일은 건너뛰고, 내용이 다르면 덮어쓰지 않고 알린다');

  // 두 창에서 같은 시각에 서로 다른 내용을 동시에
  const last = files[11], variant = Buffer.from(last.buffer.toString().split('\n').filter((_, i) => i !== 5).join('\n'));
  await Promise.all([uploadFiles(a.page, [last]), uploadFiles(b.page, [{ name: last.name, buffer: variant }])]);
  await Promise.all([a, b].map((w) => w.page.getByRole('dialog').getByRole('button', { name: '확인', exact: true }).waitFor({ timeout: 30_000 })));
  const said = await Promise.all([a, b].map((w) => w.page.getByRole('dialog').innerText()));
  check(said.filter((s) => s.includes('다 올렸어요')).length === 1 && said.filter((s) => s.includes('내용이 달라요')).length === 1, '동시에 올리면 하나만 저장되고 다른 쪽은 안내를 받는다');
  await Promise.all([closeDialog(a.page), closeDialog(b.page)]);
  await Promise.all([count(a.page, 12), count(b.page, 12)]);

  // 이름에 시각이 없는 파일, 그리고 엑셀 한글(CP949)에만 있는 글자
  const cp = Buffer.concat([Buffer.from(text.replace(/^\ufeff/, '').split('\n')[0]), Buffer.from('\n'), Buffer.from('X, a, b, 1, 1, 0, 0, 0, 0, 9, 9, 9, 9, 100, 1, 1, 1, 1, 1, 1\n')]);
  const table = await a.page.evaluate((s) => { const d = new TextDecoder('euc-kr'), m = {}; for (let x = 0x81; x < 0xff; x++) for (let y = 0x41; y < 0xff; y++) { const c = d.decode(new Uint8Array([x, y])); if (c.length === 1 && s.includes(c)) m[c] ??= [x, y]; } return m; }, `${cp}힣`);
  const encoded = Buffer.from([...cp.toString().replace('X', '힣')].flatMap((c) => (c.charCodeAt(0) < 128 ? [c.charCodeAt(0)] : table[c])));
  await uploadFiles(a.page, [{ name: '받은파일.csv', buffer: encoded }]);
  await dialog.getByText('파일 이름에 시각이 없어요').waitFor();
  const day = new Date(files[0].t - 86400_000).toISOString();
  await dialog.getByLabel('받은 날짜').fill(day.slice(0, 10));
  await dialog.getByLabel('받은 시각').fill('10:20:30');
  await dialog.getByRole('button', { name: '이 시각으로 저장' }).click();
  await dialog.getByText('다 올렸어요').waitFor();
  await dialog.getByRole('button', { name: /잘못 올렸어요/ }).click();
  await count(a.page, 12);
  check(true, '시각이 없으면 묻고, 잘못 올렸으면 한 번에 되돌린다');

  // 끌어다 놓기
  await a.page.evaluate(([name, body]) => {
    const d = new DataTransfer();
    d.items.add(new File([body], name, { type: 'text/csv' }));
    for (const type of ['dragenter', 'dragover', 'drop']) document.body.dispatchEvent(new DragEvent(type, { dataTransfer: d, bubbles: true, cancelable: true }));
  }, [again.name, text]);
  await dialog.getByText('이미 있어서 건너뛰었어요').waitFor();
  await a.page.keyboard.press('Escape');
  check(await dialog.count() === 0, '화면 아무 데나 놓아도 올라가고, Esc로 닫는다');

  // 키보드만으로 화면 옮기기
  await a.page.locator('nav button', { hasText: '전체 명단' }).focus();
  await a.page.keyboard.press('Enter');
  await a.page.getByRole('heading', { name: '전체 명단' }).waitFor();
  const search = a.page.getByRole('searchbox').or(a.page.getByPlaceholder(/이름/)).first();
  await search.fill('호랑이');
  await a.page.waitForTimeout(200);
  const names = await a.page.locator('tbody .name').allInnerTexts();
  check(names.length > 0 && names.every((n) => n.includes('호랑이')), '키보드로 화면을 옮기고 이름을 찾는다');
  await a.page.locator('tbody .pick input').nth(0).check();
  await a.page.locator('tbody .pick input').nth(1).check();
  await a.page.getByRole('button', { name: '2명 비교하기' }).click();
  await dialog.locator('svg').first().waitFor();
  check(await dialog.locator('svg').count() >= 4, '두 사람을 골라 그래프로 비교한다');
  await a.page.keyboard.press('Escape');

  // 그래프를 끌어서 기간 고르기
  await tab(a.page, '홈');
  const chart = a.page.locator('.chart').first();
  await a.page.getByRole('button', { name: '모두 빼기' }).click();
  await chart.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  const box = await chart.boundingBox();
  const y = box.y + box.height / 2;
  await a.page.mouse.move(box.x + box.width * 0.5, y);
  await a.page.mouse.down();
  await a.page.mouse.move(box.x + box.width * 0.6, y, { steps: 5 });
  await a.page.mouse.move(box.x + box.width * 0.97, y, { steps: 5 });
  await a.page.mouse.up();
  await a.page.waitForTimeout(200);
  if (process.env.SHOTS) await a.page.screenshot({ path: `${process.env.SHOTS}/drag.png` });
  check(await a.page.getByRole('button', { name: '직접 고르기' }).first().getAttribute('aria-pressed') === 'true', '그래프를 끌면 그 기간만 본다');
  // 두 사람이 부딪쳤을 때 저장소가 한쪽을 물리는 응답(409)은 브라우저가 스스로 적는 것이라 막을 수 없다.
  const problems = [...a.problems, ...b.problems].filter((p) => !p.includes('409'));
  check(!problems.length, `콘솔 오류 없음 ${problems}`);

  // 인터넷이 끊겨도 보관한 자료로 보고, 다시 이어진다
  await b.page.route(/firestore|:8080/i, (r) => r.abort());
  await b.page.reload();
  await b.page.getByText('연결이 끊겼어요').waitFor({ timeout: 40_000 });
  check(await b.page.getByText('모두 12개').isVisible(), '끊겨도 보관한 자료를 보여준다');
  await b.page.unroute(/firestore|:8080/i);
  await b.page.evaluate(() => dispatchEvent(new Event('online')));
  await ready(b.page);
  check(true, '다시 연결되면 저절로 이어진다');
});
