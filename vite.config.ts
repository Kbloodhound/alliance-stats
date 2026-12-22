import { defineConfig } from 'vitest/config';

// 사이트 주소가 https://아이디.github.io/alliance-stats/ 이므로 하위 경로를 쓴다.
// 저장소 이름을 바꾸면 GitHub Actions가 새 이름을 SITE_BASE로 넣어 준다.
export default defineConfig(({ mode }) => ({
  base: process.env.SITE_BASE || '/alliance-stats/',
  oxc: { jsx: { runtime: 'automatic', importSource: 'preact' } },
  define: { __EMULATOR__: JSON.stringify(mode === 'emulator' ? process.env.EMULATOR || '127.0.0.1:8080' : '') },
  plugins: [{
    // 허용한 곳 말고는 어디에도 연결하지 못하게 한다. 개발 서버에서는 새로고침 기능과 부딪혀 빌드할 때만 넣는다.
    name: 'csp',
    apply: 'build',
    transformIndexHtml: (html) => html.replace('<!--csp-->', `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src https://firestore.googleapis.com${mode === 'emulator' ? ' http://127.0.0.1:*' : ''}; manifest-src 'self'; base-uri 'none'; form-action 'none'">`),
  }],
  build: { target: 'es2022', chunkSizeWarningLimit: 700 },
  test: {
    projects: [
      { extends: true, test: { name: 'unit', include: ['tests/unit/**/*.test.ts'] } },
      { extends: true, test: { name: 'rules', include: ['tests/rules/**/*.test.ts'], fileParallelism: false, testTimeout: 20_000 } },
    ],
  },
}));
