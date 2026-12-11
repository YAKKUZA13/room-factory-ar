import { defineConfig } from 'vite';

export default defineConfig({
  publicDir: false,
  build: {
    ssr: 'server/start-campaign.ts',
    target: 'node22',
    outDir: 'dist-server',
    rolldownOptions: { output: { entryFileNames: 'campaign.mjs' } },
  },
});
