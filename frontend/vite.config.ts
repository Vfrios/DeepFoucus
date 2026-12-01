import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { execSync } from 'node:child_process';
import pkg from './package.json';

function getAppVersion() {
  const execOpts = { stdio: ['ignore', 'pipe', 'ignore'] as const, timeout: 5000 };
  try {
    let commitCount = Number(execSync('git rev-list --count HEAD', execOpts).toString().trim());
    const commitHash = (
      process.env.RENDER_GIT_COMMIT?.slice(0, 7) ||
      execSync('git rev-parse --short HEAD', execOpts).toString().trim()
    );

    // Em clones rasos (ex.: Render --depth 1), rev-list retorna 1; tenta buscar só o histórico de commits
    if (!Number.isFinite(commitCount) || commitCount <= 1) {
      try {
        execSync('git fetch --unshallow --filter=blob:none', execOpts);
        commitCount = Number(execSync('git rev-list --count HEAD', execOpts).toString().trim());
      } catch {
        // Fallback sem rede/auth: usa timestamp do commit para sempre incrementar a cada commit
      }
    }

    if (Number.isFinite(commitCount) && commitCount > 1) {
      return `v${pkg.version}.${commitCount} (${commitHash})`;
    }

    const commitStamp = execSync('git show -s --format=%cd --date=format:%y%m%d%H%M HEAD', execOpts)
      .toString()
      .trim();
    return commitStamp
      ? `v${pkg.version}.${commitStamp} (${commitHash})`
      : `v${pkg.version} (${commitHash})`;
  } catch {
    const hash = process.env.RENDER_GIT_COMMIT?.slice(0, 7);
    return hash ? `v${pkg.version} (${hash})` : `v${pkg.version}`;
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
