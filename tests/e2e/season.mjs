/** 시즌: 기존 방 그대로 열기 → 새 시즌 알림 → 마감 → 늦은 파일 → 지난 시즌 보기 → 비교 → 묶음 → 마감 취소 */
import { readFile } from 'node:fs/promises';
import { check, closeDialog, main, makeRoom, open, PHONE, ready, readSettings, seasonFiles, seed, stampOf, tab, uploadFiles, wide, writeSettings } from './lib.mjs';

const LEGACY = '{"resetDay":0,"resetHour":0,"opMin":30,"opMax":120}';
const shot = async (w, name, fullPage = false) => { if (process.env.SHOTS) await w.page.screenshot({ path: `${process.env.SHOTS}/${name}.png`, fullPage }); };
const part = async (w, id) => { await tab(w.page, '자료 관리'); if (await w.page.locator(`#${id}`).getAttribute('open') === null) await w.page.locator(`#${id} > summary`).click(); };
const seasonBar = (w) => w.page.getByTestId('season');
const goSeason = async (w, name) => { const s = seasonBar(w).locator('select'); await s.selectOption(await s.locator('option', { hasText: name }).getAttribute('value')); };
const cached = (w) => w.page.evaluate(async () => {
  const name = (await indexedDB.databases()).map((d) => d.name).find((n) => n.startsWith('alliance-'));
  const db = await new Promise((ok) => { const r = indexedDB.open(name); r.onsuccess = () => ok(r.result); });
  const n = await new Promise((ok) => { const r = db.transaction('files').objectStore('files').count(); r.onsuccess = () => ok(r.result); });
  db.close();
  return n;
});
/** 모든 화면을 훑어 넘침과 이상한 글자를 찾는다. */
async function sweep(w, name) {
  for (const t of ['홈', '전체 명단', '작계', '문벌', '자료 관리']) {
    await tab(w.page, t);
    await w.page.waitForTimeout(120);
    const over = await wide(w.page), text = await w.page.locator('main').innerText();
    check(over <= 0 && text.length > 20 && !/NaN|undefined|Infinity|\[object|1970|2[0-9]{4}년/.test(text), `${name} ${t}: 넘침이나 이상한 글자 없음`);
  }
}

await main(async ({ url, browser }) => {
  const { old, now } = seasonFiles(), middle = old[10], last = old[29], first = old.filter((f) => f !== middle && f !== last);

  const story = async () => {
    const key = await makeRoom(), link = `${url}#r=${key}`;
    await seed(key, first);
    await writeSettings(key, LEGACY);
    const [a, b] = await Promise.all([open(browser, link), open(browser, link, PHONE)]);
    await Promise.all([ready(a.page), ready(b.page)]);
    await a.page.getByText('모두 28개').waitFor();
    check(await seasonBar(a).count() === 0 && await a.page.getByRole('heading', { name: '지금 챙겨볼 사람' }).isVisible(), '시즌 정보가 없는 기존 방이 그대로 열린다');
    check(await a.page.getByTestId('season-found').count() === 0, '시즌이 바뀌지 않았으면 묻지 않는다');

    // 새 시즌 파일을 올리면 묻는다. 저절로 마감하지는 않는다.
    await uploadFiles(a.page, now.slice(0, 3));
    await a.page.getByRole('dialog').getByTestId('season-found').waitFor();
    check(!('seasons' in await readSettings(key)), '새 시즌 같다고 묻기만 하고 저절로 마감하지 않는다');
    await b.page.getByTestId('season-found').waitFor();
    await b.page.waitForTimeout(3500);
    await shot(b, '1-자동감지-휴대폰');
    await closeDialog(a.page);
    await shot(a, '1-자동감지');

    // 두 사람이 함께 마감한다
    await Promise.all([a, b].map((w) => w.page.getByRole('button', { name: '지난 시즌 보관하기' }).click()));
    await Promise.all([a, b].map((w) => w.page.getByTestId('season-summary').waitFor()));
    const summary = await a.page.getByTestId('season-summary').innerText();
    check(summary.includes('파일 28개') && summary.includes('지워지지 않습니다') && summary.includes('3개는 새 시즌'), '무엇이 보관되는지 먼저 보여준다');
    check(await a.page.getByLabel('시즌 이름').inputValue() === '시즌 1', '이름은 저절로 채워진다');
    check(await b.page.locator('dialog').evaluate((el) => el.scrollWidth <= el.clientWidth), '휴대폰에서 마감 창이 옆으로 넘치지 않는다');
    await shot(a, '2-마감창');
    await shot(b, '2-마감창-휴대폰');
    await b.page.getByLabel('시즌 이름').fill('다른 이름');
    await Promise.all([a, b].map((w) => w.page.getByRole('button', { name: '이대로 보관하기' }).click()));
    await Promise.all([a, b].map((w) => w.page.getByText('모두 3개').waitFor()));
    check((await readSettings(key)).seasons.length === 1, '두 사람이 함께 마감해도 한 번만 나뉜다');
    // 이긴 쪽 이름을 바꿔 둔다
    await part(a, 'seasons');
    await a.page.getByRole('button', { name: /이름 바꾸기/ }).click();
    const dialog = a.page.getByRole('dialog');
    if (await dialog.getByLabel('새 이름').inputValue() === '시즌 1') await dialog.getByRole('button', { name: '닫기' }).click();
    else { await dialog.getByLabel('새 이름').fill('시즌 1'); await dialog.getByRole('button', { name: '바꾸기', exact: true }).click(); }
    await seasonBar(b).locator('option', { hasText: '시즌 1' }).waitFor({ state: 'attached' });
    check(true, '이름을 바꾸면 다른 창에도 나타난다');

    // 늦게 올린 파일
    await tab(a.page, '홈');
    await uploadFiles(a.page, [middle]);
    await dialog.getByText('1개는 파일 시각에 맞춰 지난 시즌').waitFor();
    await closeDialog(a.page);
    check(await a.page.getByText('모두 3개').isVisible(), '지난 시즌 파일을 늦게 올려도 현재 시즌에 섞이지 않는다');
    await uploadFiles(a.page, [last]);
    await dialog.getByTestId('season-leftover').waitFor();
    await closeDialog(a.page);
    await a.page.getByTestId('season-leftover').getByRole('button', { name: /넣기/ }).click();
    await a.page.getByText('모두 3개').waitFor();
    check(await a.page.getByTestId('season-found').count() === 0 && (await readSettings(key)).seasons.length === 1, '마감 뒤에 온 진짜 마지막 파일도 물어보고 지난 시즌에 넣는다');

    // 지난 시즌 보기와 보호
    await a.page.waitForTimeout(6500);
    await shot(a, '3-현재시즌-시즌고르기');
    await goSeason(a, '시즌 1');
    await a.page.getByText('자료 30개 · 보관 중').waitFor();
    check(await seasonBar(a).getByText('보고 있어요').isVisible(), '지난 시즌을 보는 중임을 알린다');
    await shot(a, '4-지난시즌');
    await sweep(a, '지난 시즌');
    check(await a.page.locator('#files').getByRole('button', { name: /지우기/ }).count() === 0 && await a.page.locator('#files input[type=checkbox]').count() === 0, '보관된 시즌에는 지우기 버튼이 없다');
    await shot(a, '5-지난시즌-자료관리');

    // 시즌을 모르는 옛 화면이 설정을 저장해도 구분이 되살아난다
    await writeSettings(key, LEGACY.replace('"resetDay":0', '"resetDay":2'));
    for (let i = 0; i < 40 && !(await readSettings(key)).seasons; i++) await a.page.waitForTimeout(250);
    const healed = await readSettings(key);
    check(healed.seasons?.length === 1 && healed.resetDay === 2, '옛 화면이 설정을 저장해도 시즌 구분이 되살아난다');
    await writeSettings(key, JSON.stringify({ ...healed, resetDay: 0 }));

    // 비교
    await part(a, 'seasons');
    await a.page.getByText('시즌끼리 비교하기').click();
    await a.page.getByRole('button', { name: '비교 창 열기' }).click();
    await dialog.getByTestId('compare-span').waitFor();
    const said = await dialog.innerText();
    check(said.includes('첫 파일부터') && said.includes('아직 정확하지 않아요') && said.includes('값이 불완전해요') && said.includes('닉네임'), '같은 일수까지 견주고, 믿기 어려운 까닭과 닉네임을 안내한다');
    check(await dialog.getByRole('button', { name: /새로 온 사람 [1-9]/ }).isVisible() && await dialog.getByRole('button', { name: /이번 시즌에 없음 [1-9]/ }).isVisible(), '한 시즌에만 있는 사람은 따로 둔다');
    await dialog.getByRole('button', { name: '시즌 전체' }).click();
    await dialog.getByText('아직 진행 중이라').waitFor();
    for (const who of [/새로 온 사람/, /이번 시즌에 없음/]) {
      await dialog.getByRole('button', { name: who }).click();
      check(!/NaN|undefined/.test(await dialog.innerText()), `비교 표에 이상한 글자 없음 ${who}`);
    }
    await a.page.keyboard.press('Escape');

    // 시즌 묶음
    const [saved] = await Promise.all([a.page.waitForEvent('download'), a.page.getByRole('button', { name: '시즌 1 한 묶음으로 받기' }).click()]);
    check(saved.suggestedFilename() === '동맹통계_시즌 1.zip', '시즌 하나를 한 묶음으로 받는다');
    const zip = await readFile(await saved.path()), d = await open(browser, `${url}#r=${await makeRoom()}`);
    await ready(d.page);
    await uploadFiles(d.page, [{ name: '묶음.zip', mimeType: 'application/zip', buffer: zip }]);
    await d.page.getByRole('button', { name: '되살리기', exact: true }).click();
    await d.page.getByText('30개를 되살렸어요').waitFor();
    await d.page.getByText('지난 시즌 구분 1개도').waitFor();
    await closeDialog(d.page);
    await goSeason(d, '시즌 1');
    await d.page.getByText('자료 30개 · 보관 중').waitFor();
    check(true, '묶음을 새 방에 되살리면 지난 시즌으로 들어간다');

    // 마감 취소
    await a.page.getByRole('button', { name: '시즌 1 마감 취소' }).click();
    await dialog.getByRole('button', { name: '마감 취소하기' }).click();
    await b.page.getByText('모두 33개').waitFor();
    check(await b.page.getByText('마감이 취소됐어요').isVisible(), '마감을 취소하면 합쳐지고 다른 창에도 알린다');
    await part(a, 'files');
    await a.page.locator('#files').getByRole('button', { name: /지우기/ }).first().waitFor();
    check(true, '취소한 뒤에는 지울 수 있다');
    for (const [n, w] of [['PC', a], ['휴대폰', b], ['새 방', d]]) {
      const bad = w.problems.filter((p) => !/409|403|400/.test(p)); // 두 사람이 부딪쳤을 때의 응답은 브라우저가 스스로 적는다
      check(!bad.length, `${n}: 콘솔 오류 없음 ${bad}`);
    }
  };

  /** 새 기기는 현재 시즌만 읽고, 지난 시즌은 고를 때 읽는다 */
  const reads = async () => {
    const key = await makeRoom();
    await seed(key, [...old, ...now.slice(0, 3)]);
    await writeSettings(key, JSON.stringify({ seasons: [[stampOf(last.t), '시즌 1']] }));
    const w = await open(browser, `${url}#r=${key}`);
    await ready(w.page);
    await w.page.getByText('모두 3개').waitFor();
    const before = await cached(w);
    check(before === 4, `새 기기는 현재 시즌 3개와 지난 시즌의 마지막 1개만 읽는다(${before}개)`);
    check(await w.page.locator('.toast').count() === 0, '처음 열 때는 시즌이 보관됐다는 알림을 띄우지 않는다');
    await goSeason(w, '시즌 1');
    await w.page.getByText('자료 30개 · 보관 중').waitFor();
    check(await cached(w) === 33, '지난 시즌은 고를 때 읽는다');
    await w.page.reload();
    await ready(w.page);
    await w.page.getByText('모두 3개').waitFor();
    await w.context.setOffline(true);
    await goSeason(w, '시즌 1');
    await w.page.getByText('자료 30개 · 보관 중').waitFor();
    check(true, '받아 둔 지난 시즌은 다시 받지 않는다(인터넷 없이도 보인다)');
  };

  /** 새 시즌에 파일이 0개, 1개일 때 */
  const fresh = async () => {
    const key = await makeRoom(), w = await open(browser, `${url}#r=${key}`, PHONE);
    await seed(key, first);
    await ready(w.page);
    await w.page.getByText('모두 28개').waitFor();
    await part(w, 'seasons');
    await w.page.getByRole('button', { name: '시즌 마감하기' }).click();
    await w.page.getByRole('button', { name: '이대로 보관하기' }).click();
    await w.page.getByText('새 시즌의 첫 파일을 올려 주세요').waitFor();
    check(true, '새 시즌에 파일이 없으면 첫 파일을 올리라고 안내한다');
    await w.page.waitForTimeout(500);
    await shot(w, '6-새시즌-파일0개-휴대폰');
    await sweep(w, '파일 0개');
    await tab(w.page, '홈');
    await uploadFiles(w.page, now.slice(0, 1));
    await w.page.getByText('첫 자료예요').waitFor();
    await closeDialog(w.page);
    await w.page.getByText('파일을 하나만 더 올려 주세요').waitFor();
    await sweep(w, '파일 1개');
    await goSeason(w, '시즌 1');
    await tab(w.page, '홈');
    await w.page.getByText('자료 28개 · 보관 중').waitFor();
    await w.page.waitForTimeout(500);
    await sweep(w, '휴대폰 지난 시즌');
    await seasonBar(w).getByRole('button', { name: '현재 시즌으로 돌아가기' }).click();
    check(!w.problems.length, `새 시즌: 콘솔 오류 없음 ${w.problems}`);
  };

  /** 체험 화면에서도 모두 눌러 볼 수 있다 */
  const demo = async () => {
    const [w, p] = await Promise.all([open(browser, `${url}?demo`), open(browser, `${url}?demo`, PHONE)]);
    for (const x of [w, p]) {
      const kind = x === w ? '' : '-휴대폰';
      await x.page.getByRole('heading', { name: '지금 챙겨볼 사람' }).waitFor();
      check(await seasonBar(x).locator('option').count() === 2, '체험 화면에 지난 시즌과 현재 시즌이 있다');
      await shot(x, `7-체험-현재시즌${kind}`);
      await goSeason(x, '시즌 1');
      await x.page.getByRole('heading', { name: '시즌 끝 무렵 눈에 띈 사람' }).waitFor();
      await shot(x, `7-체험-지난시즌${kind}`);
      await part(x, 'seasons');
      await x.page.waitForTimeout(200);
      await shot(x, `7-체험-시즌관리${kind}`);
      await x.page.getByText('시즌끼리 비교하기').click();
      await x.page.getByRole('button', { name: '비교 창 열기' }).click();
      await x.page.getByTestId('compare-span').waitFor();
      check(await wide(x.page) <= 0, '비교 창이 옆으로 넘치지 않는다');
      await shot(x, `8-시즌비교${kind}`);
      check(!x.problems.length, `체험: 콘솔 오류 없음 ${x.problems}`);
    }
  };
  await Promise.all([story(), reads(), fresh(), demo()]);
});
