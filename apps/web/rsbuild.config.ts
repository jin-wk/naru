import { defineConfig, loadEnv } from '@rsbuild/core';
import { pluginReact } from '@rsbuild/plugin-react';

// 루트 .env에서 PUBLIC_* 변수만 클라이언트에 노출한다.
const { publicVars } = loadEnv({ cwd: '../..' });

export default defineConfig({
  plugins: [pluginReact()],
  source: {
    entry: { index: './src/main.tsx' },
    define: publicVars,
  },
  html: { template: './index.html', title: 'NotifyHub' },
  server: { port: 5173 },
});
