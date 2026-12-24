import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react()],
  build: { assetsInlineLimit: 0 }, // the content security policy allows no inline assets
  server: { port: 5190, strictPort: true, proxy: { '/api': 'http://localhost:4100' } },
});
