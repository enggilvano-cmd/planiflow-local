import { defineConfig, loadEnv, type Plugin } from "vite";
import fs from "fs";
import react from "@vitejs/plugin-react-swc";
import path from "path";
import { componentTagger } from "lovable-tagger";
import { VitePWA } from 'vite-plugin-pwa';

/**
 * Grava dist/version.json com a hora real do build, em QUALQUER forma de
 * build (npm run build, vite build...). O app compara o buildTime para avisar
 * que há versão nova; antes o arquivo vinha fixo do repositório e a versão
 * publicada continuava dizendo 22/12 mesmo depois de republicar.
 */
function versionJson(): Plugin {
  let outDir = "dist";
  return {
    name: "planiflow-version-json",
    apply: "build",
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir);
    },
    closeBundle() {
      const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, "package.json"), "utf-8"));
      const data = {
        version: pkg.version || "1.0.0",
        buildTime: new Date().toISOString(),
        appName: "PlaniFlow",
        buildNumber: process.env.BUILD_NUMBER || "local",
      };
      fs.writeFileSync(path.join(outDir, "version.json"), JSON.stringify(data, null, 2));
    },
  };
}

/**
 * Endereço oficial do app nas prévias de link (WhatsApp, Facebook, X): essas
 * redes exigem URL completa na imagem. Troque por VITE_SITE_URL no ambiente.
 */
const DEFAULT_SITE_URL = "https://app.planiflow.com.br";

function siteUrlInHtml(siteUrl: string): Plugin {
  const url = siteUrl.replace(/\/+$/, "");
  return {
    name: "planiflow-site-url",
    transformIndexHtml(html) {
      return html.replace(/%SITE_URL%/g, url);
    },
  };
}

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => ({
  server: {
    host: "::",
    port: 8080,
  },
  build: {
    // Enable code splitting for better caching
    rollupOptions: {
      output: {
        manualChunks: {
          // Vendor libraries
          'react-vendor': ['react', 'react-dom'],
          'query-vendor': ['@tanstack/react-query'],
          'ui-vendor': ['@radix-ui/react-dialog', '@radix-ui/react-dropdown-menu', '@radix-ui/react-select'],
          'form-vendor': ['react-hook-form', 'zod', '@hookform/resolvers'],
          'supabase-vendor': ['@supabase/supabase-js'],
          
          // Heavy components
          'analytics-chunk': ['recharts'],
          'excel-chunk': ['xlsx'],
          'pdf-chunk': ['jspdf', 'html-to-image'],
          'date-chunk': ['date-fns'],

          // Sem chunks manuais de código do APP: as páginas já são carregadas sob
          // demanda (lazy) no Index. Forçar AnalyticsPage/FixedTransactionsPage/
          // TransactionsPage num chunk fazia o Rollup arrastar dependências
          // compartilhadas com o Dashboard para dentro dele — o Index passava a
          // importá-lo estaticamente e as 3 páginas eram baixadas na abertura.
        },
        // Optimize chunk size
        chunkFileNames: (chunkInfo) => {
          if (chunkInfo.name?.includes('vendor')) {
            return 'assets/vendor/[name]-[hash].js';
          }
          return 'assets/chunks/[name]-[hash].js';
        },
        // ✅ PRIORITY 3: Asset naming for better caching
        assetFileNames: (assetInfo) => {
          const info = assetInfo.name?.split('.') || [];
          const ext = info[info.length - 1];
          if (/png|jpe?g|svg|gif|tiff|bmp|ico/i.test(ext || '')) {
            return 'assets/images/[name]-[hash][extname]';
          } else if (/woff2?|eot|ttf|otf/i.test(ext || '')) {
            return 'assets/fonts/[name]-[hash][extname]';
          }
          return 'assets/[name]-[hash][extname]';
        },
      },
    },
    // Optimize build performance
    target: 'esnext',
    minify: 'esbuild',
    sourcemap: mode === 'development',
    
    // ✅ PRIORITY 3: Enhanced bundle size limits
    chunkSizeWarningLimit: 500, // Warn at 500KB
    
    // Report large chunks
    reportCompressedSize: true,
    
    // CSS code splitting
    cssCodeSplit: true,
    
    // ✅ PRIORITY 3: Optimize module preload
    modulePreload: {
      polyfill: true,
      resolveDependencies: (filename, deps) => {
        // Preload critical chunks
        return deps.filter(dep => 
          dep.includes('react-vendor') || 
          dep.includes('query-vendor')
        );
      },
    },
  },
  
  // ✅ BUG FIX #20: Performance budgets configuration
  // These limits ensure the app stays fast
  performance: {
    // Thresholds for warnings (in KB)
    maxEntrypointSize: 400, // Main entry point should be < 400KB
    maxAssetSize: 300,      // Individual assets should be < 300KB
    hints: mode === 'production' ? 'warning' : false,
  },
  // Enable tree shaking
  optimizeDeps: {
    include: [
      'react',
      'react-dom',
      '@tanstack/react-query',
      'es-toolkit/compat/get'
    ],
    exclude: [
      'xlsx',
      'jspdf',
      'html-to-image'
    ]
  },
  // Fix ESM compatibility issues
  ssr: {
    noExternal: ['recharts', 'es-toolkit']
  },
  define: {
    // Remove unused environment variables
    'process.env.NODE_ENV': JSON.stringify(mode),
    'global': 'globalThis',
  },
  plugins: [
    react(),
    versionJson(),
    siteUrlInHtml(loadEnv(mode, process.cwd(), "VITE_").VITE_SITE_URL || DEFAULT_SITE_URL),
    // Só no desenvolvimento (padrão do template Lovable). Na versão instalada o
    // plugin já não faz nada fora do sandbox da Lovable (LOVABLE_DEV_SERVER),
    // mas fica explícito que ele não participa do build de produção.
    mode === 'development' && componentTagger(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['favicon.ico', 'apple-touch-icon.png', 'mask-icon.svg'],
      manifestFilename: 'manifest.webmanifest',
      manifest: false, // Usar o manifest.webmanifest do public/
      workbox: {
        globPatterns: ['**/*.{js,css,html,ico,png,svg,woff2}'],
        // Excluir explicitamente version.json e manifest.webmanifest do precache de geração automática
        globIgnores: ['**/node_modules/**/*', 'version.json', 'manifest.webmanifest'],
        maximumFileSizeToCacheInBytes: 10 * 1024 * 1024, // 10MB
        runtimeCaching: [
          // Rota específica para version.json - NUNCA CACHEAR
          {
            urlPattern: /version\.json/,
            handler: 'NetworkOnly',
            options: {
              cacheName: 'version-check'
            }
          },
          {
            urlPattern: /^https:\/\/api\./,
            handler: 'NetworkFirst',
            options: {
              cacheName: 'api-cache',
              expiration: {
                maxEntries: 100,
                maxAgeSeconds: 60 * 60 // 1 hour
              }
            }
          },
          {
            urlPattern: /\.(?:png|jpg|jpeg|svg|gif|webp)$/,
            handler: 'CacheFirst',
            options: {
              cacheName: 'image-cache',
              expiration: {
                maxEntries: 200,
                maxAgeSeconds: 60 * 60 * 24 * 30 // 30 days
              }
            }
          }
        ]
      }
    })
  ],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  // Performance optimizations
  esbuild: {
    drop: mode === 'production' ? ['console', 'debugger'] : [],
    minifyIdentifiers: mode === 'production',
    minifySyntax: mode === 'production',
    minifyWhitespace: mode === 'production',
  }
}));