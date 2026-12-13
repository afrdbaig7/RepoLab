import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

function inlineAssetsPlugin(): Plugin {
  return {
    name: 'repolab-inline-assets',
    apply: 'build',
    enforce: 'post',
    generateBundle(_options, bundle) {
      const htmlAsset = bundle['index.html'];
      if (!htmlAsset || htmlAsset.type !== 'asset' || typeof htmlAsset.source !== 'string') {
        return;
      }

      let html = htmlAsset.source;
      const toDelete: string[] = [];

      for (const [fileName, chunk] of Object.entries(bundle)) {
        if (chunk.type === 'asset' && fileName.endsWith('.css') && typeof chunk.source === 'string') {
          const escaped = chunk.source.replace(/<\/style>/gi, '<\\/style>');
          const linkRe = new RegExp(`<link[^>]+href=["'][^"']*${fileName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}["'][^>]*>`, 'i');
          if (linkRe.test(html)) {
            html = html.replace(linkRe, () => `<style>${escaped}</style>`);
            toDelete.push(fileName);
          }
        } else if (chunk.type === 'chunk' && chunk.isEntry) {
          const escaped = chunk.code.replace(/<\/script>/gi, '<\\/script>');
          const scriptRe = new RegExp(`<script[^>]+src=["'][^"']*${fileName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}["'][^>]*><\\/script>`, 'i');
          if (scriptRe.test(html)) {
            html = html.replace(scriptRe, () => `<script type="module">${escaped}</script>`);
            toDelete.push(fileName);
          }
        }
      }

      for (const key of toDelete) {
        delete bundle[key];
      }
      htmlAsset.source = html;
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [react(), inlineAssetsPlugin()],
  build: {
    outDir: 'dist',
    assetsInlineLimit: 100_000_000,
    cssCodeSplit: false,
    rollupOptions: {
      output: {
        inlineDynamicImports: true,
      },
    },
  },
});
