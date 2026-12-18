import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  base: './',
  plugins: [react()],
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) return undefined;
          if (id.includes('recharts') || id.includes('d3-')) return 'vendor-recharts';
          if (id.includes('lightweight-charts')) return 'vendor-lightweight-charts';
          if (id.includes('@tanstack/react-table')) return 'vendor-tanstack-table';
          if (id.includes('lucide-react')) return 'vendor-lucide';
          return undefined;
        },
      },
    },
  },
  test: {
    environment: 'node',
    globals: true,
    include: ['src/**/*.test.ts'],
  },
});
