import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  /* Bound to every interface, not just loopback.
     The phone loads this bundle from the desktop's LAN address — the URL the
     pairing QR encodes — and Vite serves only localhost unless told otherwise,
     which made every scan land on a page that would not load. */
  server: {
    host: true,
    port: Number(process.env.VITE_PORT ?? 5173),
    strictPort: false,
  },
  preview: { host: true },
  base: './',
  build: {
    outDir: 'dist',
    emptyOutDir: true
  }
});
