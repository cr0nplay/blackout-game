import { defineConfig } from 'vitest/config';
export default defineConfig({base:'./',server:{proxy:{'/api':'http://127.0.0.1:8788'}},test:{include:['tests/*.test.ts'],maxWorkers:2}, build:{chunkSizeWarningLimit:1600,rollupOptions:{input:{game:'index.html',feedbackAdmin:'admin-feedback.html'},output:{manualChunks:{phaser:['phaser']}}}}});
