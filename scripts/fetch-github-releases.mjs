#!/usr/bin/env node
/**
 * Mirrors .zip DFU firmware release assets from github.com/delormej/irt into public/firmware/
 * so the static GitHub Pages PWA can fetch them same-origin without hitting GitHub's
 * release-assets.githubusercontent.com CORS restriction.
 */
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const OWNER = 'delormej';
const REPO = 'irt';
const SLUG = `${OWNER}/${REPO}`;
const API_URL = `https://api.github.com/repos/${SLUG}/releases?per_page=20`;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR = path.resolve(__dirname, '..', 'public', 'firmware');

function sanitizeSegment(seg) {
  return seg.replace(/[^a-zA-Z0-9._-]/g, '_');
}

async function main() {
  const headers = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'irt-pwa-firmware-mirror',
  };
  if (process.env.GITHUB_TOKEN) {
    headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  }

  await rm(OUT_DIR, { recursive: true, force: true });
  await mkdir(OUT_DIR, { recursive: true });

  const manifest = {
    generatedAt: new Date().toISOString(),
    repo: SLUG,
    releases: [],
  };

  let rawReleases;
  try {
    const res = await fetch(API_URL, { headers });
    if (!res.ok) {
      console.warn(`[fetch-github-releases] GitHub API returned HTTP ${res.status}; writing empty manifest.`);
      await writeFile(path.join(OUT_DIR, 'manifest.json'), JSON.stringify(manifest, null, 2));
      return;
    }
    rawReleases = await res.json();
  } catch (err) {
    console.warn(`[fetch-github-releases] Failed to reach GitHub API (${err.message}); writing empty manifest.`);
    await writeFile(path.join(OUT_DIR, 'manifest.json'), JSON.stringify(manifest, null, 2));
    return;
  }

  if (!Array.isArray(rawReleases)) {
    await writeFile(path.join(OUT_DIR, 'manifest.json'), JSON.stringify(manifest, null, 2));
    return;
  }

  for (const rel of rawReleases) {
    if (!rel || rel.draft) continue;
    const tagName = typeof rel.tag_name === 'string' ? rel.tag_name : '';
    if (!tagName) continue;

    const zipAssets = (Array.isArray(rel.assets) ? rel.assets : []).filter(
      (a) => a && typeof a.name === 'string' && a.name.toLowerCase().endsWith('.zip'),
    );
    if (zipAssets.length === 0) continue;

    const safeTag = sanitizeSegment(tagName);
    const relDir = path.join(OUT_DIR, safeTag);
    await mkdir(relDir, { recursive: true });

    const mirroredAssets = [];
    for (const asset of zipAssets) {
      const safeName = sanitizeSegment(asset.name);
      const dlUrl = asset.browser_download_url;
      let mirrorPath;

      if (typeof dlUrl === 'string' && dlUrl.length > 0) {
        try {
          const dlRes = await fetch(dlUrl, { redirect: 'follow' });
          if (dlRes.ok) {
            const bytes = Buffer.from(await dlRes.arrayBuffer());
            await writeFile(path.join(relDir, safeName), bytes);
            mirrorPath = `./firmware/${safeTag}/${safeName}`;
            console.log(`[fetch-github-releases] Mirrored ${tagName}/${asset.name} (${bytes.length} bytes)`);
          } else {
            console.warn(`[fetch-github-releases] HTTP ${dlRes.status} downloading ${tagName}/${asset.name}`);
          }
        } catch (err) {
          console.warn(`[fetch-github-releases] Error downloading ${tagName}/${asset.name}: ${err.message}`);
        }
      }

      mirroredAssets.push({
        id: typeof asset.id === 'number' ? asset.id : 0,
        name: asset.name,
        size: typeof asset.size === 'number' ? asset.size : 0,
        apiUrl: typeof asset.url === 'string' ? asset.url : dlUrl,
        browserDownloadUrl: dlUrl,
        ...(mirrorPath ? { mirrorPath } : {}),
      });
    }

    manifest.releases.push({
      id: typeof rel.id === 'number' ? rel.id : 0,
      tagName,
      name: typeof rel.name === 'string' && rel.name.trim() ? rel.name.trim() : tagName,
      publishedAt: rel.published_at || rel.created_at || '',
      prerelease: rel.prerelease === true,
      htmlUrl: rel.html_url || `https://github.com/${SLUG}/releases/tag/${encodeURIComponent(tagName)}`,
      assets: mirroredAssets,
    });
  }

  await writeFile(path.join(OUT_DIR, 'manifest.json'), JSON.stringify(manifest, null, 2));
  console.log(`[fetch-github-releases] Wrote manifest with ${manifest.releases.length} release(s).`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
