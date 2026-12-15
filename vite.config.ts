import { defineConfig } from 'vite';

const repoName = process.env.GITHUB_REPOSITORY?.split('/')[1];

export default defineConfig({
  server: {
    watch: {
      // Ignore the massive C/C++ toolchain source directory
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