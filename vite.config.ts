import { defineConfig } from 'vite'

export default defineConfig({
  base: './',
  worker: { format: 'es' },
  plugins: [{
    name: 'local-development-policy',
    apply: 'serve',
    transformIndexHtml(html) {
      return html.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, '')
    },
  }],
  build: {
    rollupOptions: {
      input: { archive: 'index.html', embed: 'src/embed.tsx' },
      output: { entryFileNames: 'assets/[name].js' },
      preserveEntrySignatures: 'strict',
    },
    manifest: true,
  },
})

