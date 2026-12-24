import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// https://vite.dev/config/
export default defineConfig({
  // Relative asset paths so the built bundle also works when loaded from
  // file:// inside the Electron shell (in addition to nginx/web hosting).
  base: './',
  plugins: [
    react(),
    {
      name: 'graph-retry-url',
      apply: 'build',
      // Publish the exact lazy chunk for retries without loading it at startup.
      transformIndexHtml(_html, { bundle }) {
        const graph = Object.values(bundle ?? {}).find(item =>
          item.type === 'chunk' && item.isDynamicEntry && item.name === 'GraphView')
        if (!graph || !/^assets\/GraphView-[\w-]+\.js$/.test(graph.fileName)) {
          throw new Error('Cannot identify the graph chunk for offline recovery')
        }
        return [{ tag: 'meta', attrs: { name: 'aether-graph', content: graph.fileName } }]
      },
    },
  ],
  server: {
    port: 5173,
    // 开发期将 /api 请求代理到本地 Spring Boot 后端
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8080',
        changeOrigin: true,
      },
    },
  },
})
