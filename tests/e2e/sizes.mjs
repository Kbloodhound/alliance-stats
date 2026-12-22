/** 자료 0, 1, 200, 600개를 PC와 휴대폰 너비로 모두 훑는다. 다시 열 때 이미 받은 자료를 또 받지 않는지도 본다. */
import { check, demoFiles, main, makeRoom, open, PHONE, ready, seed, tab, wide, WIDE } from './lib.mjs';

const only = process.argv[2] ? [Number(process.argv[2])] : [0, 1, 200, 600];
await main(async ({ url, browser }) => {
  for (const count of only) {
    const key = await makeRoom(), files = count ? demoFiles(count) : [];
    await seed(key, files);
    await Promise.all([['PC', WIDE], ['휴대폰', PHONE]].map(async ([kind, options]) => {
      const name = `${count}개 ${kind}`, began = Date.now(), w = await open(browser, 'about:blank', options);
      const cdp = await w.context.newCDPSession(w.page);
      let got = 0;
      await cdp.send('Network.enable');
      cdp.on('Network.dataReceived', (e) => { got += e.dataLength; });
      await w.page.goto(`${url}#r=${key}`);
      await ready(w.page);
      if (count > 1) await w.page.getByRole('heading', { name: '지금 챙겨볼 사람' }).waitFor();
      console.log(`     ${name}: 첫 화면 ${((Date.now() - began) / 1000).toFixed(1)}초, 받은 양 ${(got / 1e6).toFixed(1)}MB`);
      for (const t of ['홈', '전체 명단', '작계', '문벌', '자료 관리']) {
        await tab(w.page, t);
        await w.page.waitForTimeout(150);
        const over = await wide(w.page), text = await w.page.locator('main').innerText();
        if (over > 0) check(false, `${name} ${t}: 옆으로 ${over}px 넘침`);
        if (/NaN|undefined|Infinity|\[object/.test(text)) check(false, `${name} ${t}: 이상한 글자`);
        if (text.length < 20) check(false, `${name} ${t}: 빈 화면`);
        if (process.env.SHOTS) await w.page.screenshot({ path: `${process.env.SHOTS}/${count}-${kind === 'PC' ? 'pc' : 'phone'}-${['홈', '전체 명단', '작계', '문벌', '자료 관리'].indexOf(t)}.png`, fullPage: true });
      }
      if (count > 1) {
        await tab(w.page, '홈');
        await w.page.getByRole('button', { name: '전체', exact: true }).click();
        await w.page.getByText(`모두 ${count}개`).waitFor({ timeout: 60_000 });
        check(true, `${name}: '전체'를 누르면 오래된 자료까지 모두 받는다`);
        const start = Date.now();
        await w.page.getByRole('button', { name: '최근 7일' }).click();
        await w.page.locator('nav button', { hasText: '전체 명단' }).click();
        await w.page.locator('tbody tr').first().waitFor();
        check(Date.now() - start < 3000, `${name}: 버튼을 누르고 ${Date.now() - start}ms 만에 표가 나온다`);
      }
      got = 0;
      const again = Date.now();
      await w.page.reload();
      await ready(w.page);
      if (count) await w.page.getByText(`모두 ${count}개`).waitFor();
      await w.page.waitForTimeout(500);
      const page = 900_000; // 사이트 파일 자체의 크기
      check(got < page, `${name}: 다시 열 때 받은 양 ${(got / 1e6).toFixed(2)}MB, ${((Date.now() - again) / 1000).toFixed(1)}초`);
      check(w.problems.length === 0, `${name}: 콘솔 오류 없음 ${w.problems}`);
      await w.context.close();
    }));
  }
});
