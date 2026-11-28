import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';

export default defineConfig({
  plugins: [react()],
  define: {
    __SAKHI_MOCK__: JSON.stringify(process.env.SAKHI_MOCK === '1'),
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  server: {
    host: true,
    port: Number(process.env.VITE_PORT ?? 5173),
    strictPort: false,
    warmup: {
      clientFiles: [
        './src/main.tsx',
        './src/App.tsx',
        './src/api.ts',
        './src/widget/widget.js'
      ]
    },
    watch: {
      ignored: [
        '**/.git/**',
        '**/dist/**',
        '**/apps/**',
        '**/server/.data/**',
        '**/apk/**',
        '**/video/**',
        '**/.test-temp/**'
      ]
    }
  },
  optimizeDeps: {
    entries: ['index.html', 'widget.html'],
    include: [
      'react',
      'react-dom',
      'lucide-react',
      'motion',
      'framer-motion',
      'katex',
      'qrcode'
    ]
  },
  preview: { host: true },
  base: './',
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    chunkSizeWarningLimit: 2500,
    rollupOptions: {
      input: {
        main: path.resolve(__dirname, 'index.html'),
        widget: path.resolve(__dirname, 'widget.html'),
      }
    }
  }
});
