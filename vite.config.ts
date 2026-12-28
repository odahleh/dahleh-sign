import fs from 'node:fs';
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

/** pdf.js loads character maps, standard fonts and image decoders at runtime; serve them from /pdfjs. */
function pdfjsAssets(): Plugin {
  return {
    name: 'pdfjs-assets',
    buildStart() {
      const from = path.resolve('node_modules/pdfjs-dist');
      const to = path.resolve('public/pdfjs');
      for (const dir of ['cmaps', 'standard_fonts', 'wasm', 'iccs']) {
        if (fs.existsSync(path.join(from, dir)) && !fs.existsSync(path.join(to, dir))) {
          fs.cpSync(path.join(from, dir), path.join(to, dir), { recursive: true });
        }
      }
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), pdfjsAssets()],
  build: { outDir: 'dist/client', emptyOutDir: true, chunkSizeWarningLimit: 1500 },
  server: {
    port: 5173,
    proxy: { '/api': 'http://localhost:3000', '/mcp': 'http://localhost:3000', '/llms.txt': 'http://localhost:3000' },
  },
});
