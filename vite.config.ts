import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

/**
 * Local dev proxy for downloading GitHub Release .zip assets from delormej/irt.
 * GitHub redirects release downloads to release-assets.githubusercontent.com without CORS headers,
 * so proxying server-side in dev lets the browser fetch any live release asset directly.
 */
function githubReleaseProxyPlugin(): Plugin {
  const prefix = '/gh-release-download/';
  return {
    name: 'github-release-proxy',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        if (!req.url || !req.url.startsWith(prefix)) {
          next();
          return;
        }
        const rest = req.url.slice(prefix.length).split('?')[0];
        const parts = rest.split('/').filter(Boolean);
        if (parts.length !== 2) {
          res.statusCode = 400;
          res.end('Expected /gh-release-download/<tag>/<asset>');
          return;
        }
        const [tag, asset] = parts;
        const upstreamUrl = `https://github.com/delormej/irt/releases/download/${tag}/${asset}`;
        try {
          const upstream = await fetch(upstreamUrl, { redirect: 'follow' });
          res.statusCode = upstream.status;
          const ct = upstream.headers.get('content-type');
          if (ct) res.setHeader('Content-Type', ct);
          const buf = Buffer.from(await upstream.arrayBuffer());
          res.end(buf);
        } catch (err) {
          res.statusCode = 502;
          res.end(`Failed to proxy GitHub release asset: ${err instanceof Error ? err.message : String(err)}`);
        }
      });
    },
  };
}

export default defineConfig({
  base: './',
  server: {
    allowedHosts: true,
  },
  preview: {
    allowedHosts: true,
  },
  plugins: [
    githubReleaseProxyPlugin(),
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['icon.svg'],
      manifest: {
        name: 'Inside Ride ANT+ Bench',
        short_name: 'IRT Bench',
        description: 'WebUSB ANT+ servo control, telemetry, and calibration tool for Inside Ride rollers.',
        theme_color: '#0e1416',
        background_color: '#0e1416',
        display: 'standalone',
        orientation: 'any',
        icons: [
          {
            src: 'icon.svg',
            sizes: 'any',
            type: 'image/svg+xml',
            purpose: 'any maskable',
          },
        ],
      },
    }),
  ],
  test: {
    globals: true,
    environment: 'node',
  },
});
