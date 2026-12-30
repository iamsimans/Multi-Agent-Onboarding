import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// The browser talks to Vite on port 5173.
// Vite forwards /api requests to the Express server on port 3001.
export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      '/api': 'http://localhost:3001',
    },
  },
});
