/** 올리기 → 결과 → 다른 창에 반영 → 지우기 → 되돌리기 → 백업 → 새 방에 되살리기 */
import { readFile } from 'node:fs/promises';
import { check, closeDialog, demoFiles, main, makeRoom, open, PHONE, PLANTED, ready, tab, uploadFiles } from './lib.mjs';

await main(async ({ url, browser }) => {
  const key = await makeRoom(), link = `${url}#r=${key}`, files = demoFiles(80);
  const [a, b] = await Promise.all([open(browser, link), open(browser, link, PHONE)]);
  await Promise.all([ready(a.page), ready(b.page)]);
  check(await a.page.getByText('게임에서 받은 CSV 파일을 올려 주세요').isVisible(), '빈 방에서는 올리기를 안내한다');

  await uploadFiles(a.page, files.slice(0, -1));
  await a.page.getByTestId('upload-done').waitFor({ timeout: 60_000 });
  check((await a.page.getByTestId('upload-done').innerText()).includes('79개'), '79개를 한꺼번에 올리고 바로 결과를 본다');
  await closeDialog(a.page);
  await b.page.getByText('모두 79개').waitFor({ timeout: 20_000 });
  check(true, '다른 창(휴대폰)에 저절로 나타난다');

  await uploadFiles(b.page, files.slice(-1));
  await b.page.getByTestId('upload-done').waitFor();
  await b.page.getByText('명이 전공을 벌었어요').waitFor();
  const done = await b.page.getByTestId('upload-done').innerText();
  check(/명이 전공을 벌었어요/.test(done) && done.includes('가장 많이 번 사람'), '무엇이 바뀌었는지 보여준다');
  await closeDialog(b.page);
  await a.page.getByText('모두 80개').waitFor();
  check(await a.page.getByText('자료가 올라왔어요').first().isVisible(), '다른 사람이 올리면 알림이 뜬다');
  if (process.env.SHOTS) await a.page.screenshot({ path: `${process.env.SHOTS}/flow.png` });
  await a.page.getByTestId('group-down').locator('.name', { hasText: PLANTED.drop }).waitFor({ timeout: 5000 });
  check(await a.page.locator('.group.stop .name', { hasText: PLANTED.stop }).isVisible(), '크게 준 사람과 멈춘 사람을 찾는다');

  // 지우기 → 되돌리기
  await tab(a.page, '자료 관리');
  await a.page.locator('.day-files[open] .acts button', { hasText: '지우기' }).first().click();
  await a.page.getByRole('button', { name: '휴지통으로 옮기기' }).click();
  await b.page.getByText('모두 79개').waitFor();
  check(true, '지우면 다른 창에서도 빠진다');
  await a.page.locator('.toast button', { hasText: '되돌리기' }).click();
  await b.page.getByText('모두 80개').waitFor();
  check(true, '알림의 되돌리기로 바로 되살린다');
  await tab(b.page, '자료 관리');
  await b.page.locator('.day-files[open] .acts button', { hasText: '지우기' }).first().click();
  await b.page.getByRole('button', { name: '휴지통으로 옮기기' }).click();
  await a.page.getByText('휴지통 1개').click();
  await a.page.locator('#trash').getByRole('button', { name: '되돌리기' }).click();
  await b.page.getByText('올린 자료 80개').waitFor();
  check(true, '휴지통에서 되돌린다');

  // 작계 표시와 이름 잇기도 함께 나눈다
  await tab(a.page, '작계');
  await a.page.getByRole('button', { name: '모두 작계로 표시' }).click();
  await a.page.getByRole('heading', { name: '사람마다 참여율' }).waitFor();
  await tab(b.page, '작계');
  await b.page.getByRole('heading', { name: '사람마다 참여율' }).waitFor();
  check(true, '작계 표시가 다른 창에도 나타난다');

  // 백업 → 새 방(키가 새어 나갔을 때 옮기는 방법)
  await tab(a.page, '자료 관리');
  await a.page.locator('.day-files[open] .acts button', { hasText: '지우기' }).last().click();
  await a.page.getByRole('button', { name: '휴지통으로 옮기기' }).click();
  await a.page.getByText('휴지통 1개').waitFor();
  await a.page.locator('#backup summary').click();
  const [saved] = await Promise.all([a.page.waitForEvent('download'), a.page.getByRole('button', { name: /전체 백업 받기/ }).click()]);
  const zip = await readFile(await saved.path());
  check(!zip.includes(key), '백업 파일에 비밀 키가 없다');
  const fresh = await makeRoom(), c = await open(browser, `${url}#r=${fresh}`);
  await ready(c.page);
  await uploadFiles(c.page, [{ name: '백업.zip', mimeType: 'application/zip', buffer: zip }]);
  await c.page.getByRole('button', { name: '되살리기', exact: true }).click();
  await c.page.getByTestId('restore-done').waitFor({ timeout: 60_000 });
  check((await c.page.getByTestId('restore-done').innerText()).includes('80개를 되살렸어요'), '새 방에 80개를 되살린다');
  await closeDialog(c.page).catch(() => c.page.keyboard.press('Escape'));
  await tab(c.page, '자료 관리');
  await c.page.getByText('올린 자료 79개').waitFor();
  check(await c.page.getByText('휴지통 1개').isVisible(), '휴지통에 있던 것은 휴지통으로 돌아온다');
  await tab(c.page, '작계');
  check(await c.page.getByRole('heading', { name: '사람마다 참여율' }).isVisible(), '작계 표시도 돌아온다');

  // 원본 그대로 받기
  await tab(c.page, '자료 관리');
  const [original] = await Promise.all([c.page.waitForEvent('download'), c.page.getByRole('button', { name: '원본 받기' }).first().click()]);
  const got = await readFile(await original.path());
  check(files.some((f) => f.buffer.equals(got)), '받은 원본이 올린 파일과 한 글자도 다르지 않다');
  // 완전히 지우기
  await c.page.getByText('휴지통 1개').click();
  await c.page.getByRole('button', { name: '완전히 지우기' }).click();
  await c.page.getByRole('dialog').getByRole('button', { name: '완전히 지우기' }).click();
  await c.page.getByText('휴지통 0개').waitFor();
  check(true, '완전히 지우기');
  for (const [n, w] of [['PC', a], ['휴대폰', b], ['새 방', c]]) check(w.problems.length === 0, `${n}: 콘솔 오류 없음 ${w.problems}`);
});
