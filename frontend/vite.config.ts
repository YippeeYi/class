import { fileURLToPath, URL } from 'node:url'

import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { protectedPaths } from './src/lib/app-route.ts'

const repositoryName = process.env.GITHUB_REPOSITORY?.split('/')[1] || 'class'

export default defineConfig({
  base: process.env.GITHUB_ACTIONS ? `/${repositoryName}/` : '/',
  plugins: [
    react(),
    tailwindcss(),
    {
      name: 'static-route-entries',
      enforce: 'post',
      generateBundle(_options, bundle) {
        const index = bundle['index.html']
        if (index?.type !== 'asset') throw new Error('Missing application HTML')
        // Drop indentation repeated in every static shell, keeping all preload links.
        if (typeof index.source === 'string') index.source = index.source.replace(/>\s+</g, '><')
        // Each known BrowserRouter path gets the same empty application shell.
        // Pages resolves /class/qb to /class/qb/ without a 404 response.
        for (const route of [...protectedPaths, '/auth', '/404']) {
          if (route === '/') continue
          this.emitFile({
            type: 'asset',
            fileName: `${route.slice(1)}/index.html`,
            source: index.source,
          })
        }
        this.emitFile({ type: 'asset', fileName: '404.html', source: index.source })
      },
    },
  ],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  build: {
    assetsInlineLimit: 0,
    // Keep shared question and picker code on lazy routes without pulling in their dependencies.
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              name: 'react',
              test: /node_modules\/(react|react-dom|scheduler)\//,
              includeDependenciesRecursively: false,
            },
            // Bundle the small, shared paper and form wrappers without pulling in lazy dependencies.
            {
              name: 'paper',
              test: /src\/components\/(ui\/(card|badge|alert|field|dialog)|archive\/(page-heading|content-frame))\.tsx$/,
              includeDependenciesRecursively: false,
            },
            { name: 'icons', test: /lucide-react\/dist\/esm\/icons\// },
            {
              name: 'questions',
              test: /src\/(features\/(games|exam|quiz)\/|pages\/(quiz|exam|play|games)-page)/,
              includeDependenciesRecursively: false,
            },
            {
              name: 'pickers',
              priority: 1,
              test: /@base-ui\/react\/(combobox|select|listbox)\//,
              includeDependenciesRecursively: false,
            },
            // Keep pickers lazy, share the remaining primitive runtime across routes.
            {
              name: 'controls',
              test: /@(base-ui|floating-ui)\//,
              includeDependenciesRecursively: false,
            },
          ],
        },
      },
    },
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
  },
  preview: {
    host: '127.0.0.1',
    port: 4173,
  },
})
