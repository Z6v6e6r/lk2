import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react()],
  resolve: { tsconfigPaths: true },
  publicDir: false,
  build: {
    outDir: 'dist/giftcard-preview',
    rollupOptions: { input: 'giftcard.html' },
  },
});
