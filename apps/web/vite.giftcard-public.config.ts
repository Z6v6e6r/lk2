import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  base: '/giftcard/',
  plugins: [react()],
  resolve: { tsconfigPaths: true },
  publicDir: false,
  build: { outDir: 'dist/giftcard-public', rollupOptions: { input: 'giftcard-public.html' } },
});
