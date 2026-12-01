import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { execSync } from 'node:child_process';

function formatVersionStamp(date: Date): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'America/Sao_Paulo',
    year: '2-digit',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value || '00';
  return `v${get('year')}.${get('month')}.${get('day')}.${get('hour')}.${get('minute')}`;
}

function getAppVersion() {
  const execOpts = { stdio: ['ignore', 'pipe', 'ignore'] as const, timeout: 5000 };
  try {
    const commitHash =
      process.env.RENDER_GIT_COMMIT?.slice(0, 7) ||
      execSync('git rev-parse --short HEAD', execOpts).toString().trim();
    const isoDate = execSync('git show -s --format=%cI HEAD', execOpts).toString().trim();
    const parsed = isoDate ? new Date(isoDate) : new Date();
    const stamp = formatVersionStamp(Number.isNaN(parsed.getTime()) ? new Date() : parsed);
    return `${stamp}(${commitHash})`;
  } catch {
    const hash = process.env.RENDER_GIT_COMMIT?.slice(0, 7);
    const stamp = formatVersionStamp(new Date());
    return hash ? `${stamp}(${hash})` : stamp;
  }
}

export default defineConfig({
  plugins: [react()],
  define: {
    __APP_VERSION__: JSON.stringify(getAppVersion()),
  },
  server: {
    host: true,
    port: 5173,
    proxy: {
      '/api': 'http://localhost:3001',
      '/ws': { target: 'ws://localhost:3001', ws: true },
    },
  },
  preview: {
    host: true,
    port: 5173,
  },
  build: {
    outDir: 'dist',
    rollupOptions: {
      // Segunda entrada: o Service Worker (src/sw.ts) vira /sw.js na raiz do build
      input: { main: 'index.html', sw: 'src/sw.ts' },
      output: {
        entryFileNames: (chunk) => (chunk.name === 'sw' ? 'sw.js' : 'assets/[name]-[hash].js'),
      },
    },
  },
});
