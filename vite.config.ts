import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

const repoName = process.env.GITHUB_REPOSITORY?.split('/')[1];

export default defineConfig({
  plugins: [
    VitePWA({
      registerType: 'autoUpdate',
      workbox: {
        globPatterns: ['**/*.{js,css,html,wasm,tar,png,svg,ico,webmanifest}'],
        maximumFileSizeToCacheInBytes: 100 * 1024 * 1024, // 100 MiB (ez80-clang.wasm is ~57 MB)
        cleanupOutdatedCaches: true,
      },
      manifest: {
        name: 'TI-84+ CE WASM Web IDE',
        short_name: 'CE Web IDE',
        description: 'Offline-capable C, C++, and eZ80 toolchain for the TI-84+ CE',
        theme_color: '#0d1117',
        background_color: '#0d1117',
        display: 'standalone',
        icons: [
          {
            src: 'icon-192.png',
            sizes: '192x192',
            type: 'image/png',
          },
          {
            src: 'icon-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'any maskable',
          },
        ],
      },
    }),
  ],
  server: {
    watch: {
      ignored: ['**/upstream/**'],
    },
  },
  base: process.env.GITHUB_ACTIONS && repoName ? `/${repoName}/` : '/',
  build: {
    target: 'es2022',
  },
  worker: {
    format: 'es',
  },
});