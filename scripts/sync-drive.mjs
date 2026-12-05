#!/usr/bin/env node
// Publishes articles from Mithila's Google Drive folder to the website.
//
// Drive layout (inside the folder whose ID is DRIVE_FOLDER_ID):
//
//   Profile/                         ← name, role, bio and photo (see profile.mjs)
//   Publish/                         ← the only other folder ever read
//     Politics/  Society/  Education & Development/  Ground Stories/  Ideas & Books/
//       article.docx                 ← Word files and Google Docs placed here go live
//       Some article/                ← optional: a folder per article groups its English + Marathi versions
//         english.docx  marathi.docx
//
// Everything else in the folder (drafts, notes) is ignored. Moving a file out of Publish takes it down.
//
//   node scripts/sync-drive.mjs                    # real sync
//   node scripts/sync-drive.mjs --fixture <dir>    # offline test (see scripts/fixtures/make-fixtures.mjs)
//
// Env: GOOGLE_SERVICE_ACCOUNT (key JSON, secret), DRIVE_FOLDER_ID (variable),
//      ALLOW_MASS_UNPUBLISH=1 to allow removing more than MAX_REMOVALS articles in one run.

import { createHash, createSign } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import sharp from 'sharp';
import { buildArticle, norm, parseSection, slugify } from './article-meta.mjs';
import { convertDocx } from './docx-to-md.mjs';
import { convertDoc, fileNameFor, toFrontmatter } from './gdocs-to-md.mjs';
import { syncProfile } from './profile.mjs';

const ROOT = resolve(new URL('..', import.meta.url).pathname);
const OUT_DIR = join(ROOT, 'src/content/gdocs');
const IMG_DIR = join(ROOT, 'public/uploads/gdocs');
const REPORT = join(ROOT, 'src/data/sync-report.json');
const MAX_REMOVALS = 3;
const MAX_IMAGE_WIDTH = 1600;
const IMG_TOKEN = 'IMAGES-TOKEN-7f3a';

const GDOC = 'application/vnd.google-apps.document';
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const FOLDER = 'application/vnd.google-apps.folder';
const PUBLISH_NAMES = new Set(['publish', 'published', 'प्रकाशित', 'प्रकाशन'].map(norm));

const args = process.argv.slice(2);
const fixtureDir = args.includes('--fixture') ? resolve(args[args.indexOf('--fixture') + 1]) : null;

const log = (...m) => console.log(...m);
const notice = (m) => console.log(`::notice::${m}`);
const warn = (m) => console.log(`::warning::${m}`);

// ---------------- Google API ----------------

async function getAccessToken(credsJson) {
  let creds;
  try {
    creds = JSON.parse(credsJson);
  } catch {
    throw new Error('GOOGLE_SERVICE_ACCOUNT is not valid JSON. Paste the whole key file content into the secret.');
  }
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const unsigned = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({
    iss: creds.client_email,
    scope: 'https://www.googleapis.com/auth/drive.readonly https://www.googleapis.com/auth/documents.readonly',
    aud: 'https://oauth2.googleapis.com/token',
    iat: now,
    exp: now + 3600,
  })}`;
  const signature = createSign('RSA-SHA256').update(unsigned).sign(creds.private_key).toString('base64url');
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${unsigned}.${signature}` }),
  });
  if (!res.ok) throw new Error(`Google sign-in failed (${res.status}): ${await res.text()}`);
  return { token: (await res.json()).access_token, email: creds.client_email };
}

async function api(token, url, { raw = false } = {}) {
  const res = await fetch(url, { headers: { authorization: `Bearer ${token}` } });
  if (!res.ok) throw new Error(`Google API ${res.status} for ${url.split('?')[0]}: ${(await res.text()).slice(0, 300)}`);
  return raw ? Buffer.from(await res.arrayBuffer()) : res.json();
}

async function listChildren(token, folderId) {
  const out = [];
  let pageToken;
  do {
    const params = new URLSearchParams({
      q: `'${folderId}' in parents and trashed = false`,
      fields: 'nextPageToken, files(id, name, mimeType, modifiedTime, createdTime)',
      pageSize: '200',
      supportsAllDrives: 'true',
      includeItemsFromAllDrives: 'true',
    });
    if (pageToken) params.set('pageToken', pageToken);
    const data = await api(token, `https://www.googleapis.com/drive/v3/files?${params}`);
    out.push(...(data.files ?? []));
    pageToken = data.nextPageToken;
  } while (pageToken);
  return out;
}

/**
 * Finds the Publish folder(s) directly inside the root and returns every file below them with its
 * folder path (relative to Publish). Files outside Publish are never listed. Throws on API errors.
 */
async function listPublished(token, rootId) {
  const top = await listChildren(token, rootId);
  const publishFolders = top.filter((f) => f.mimeType === FOLDER && PUBLISH_NAMES.has(norm(f.name)));
  const files = [];
  const queue = publishFolders.map((f) => ({ id: f.id, path: [] }));
  const seen = new Set();
  while (queue.length) {
    const { id, path } = queue.shift();
    if (seen.has(id) || path.length > 4) continue;
    seen.add(id);
    for (const f of await listChildren(token, id)) {
      if (f.mimeType === FOLDER) queue.push({ id: f.id, path: [...path, f.name] });
      else files.push({ ...f, path });
    }
  }
  return { hasPublishFolder: publishFolders.length > 0, files };
}

async function downloadImage(token, uri) {
  if (uri.startsWith('fixture:')) {
    const [, size, color] = uri.split(':');
    const [width, height] = size.split('x').map(Number);
    return sharp({ create: { width, height, channels: 3, background: `#${color}` } }).png().toBuffer();
  }
  let res = await fetch(uri, { headers: { authorization: `Bearer ${token}` } });
  if (!res.ok) res = await fetch(uri); // some contentUris are pre-signed and reject extra auth
  if (!res.ok) throw new Error(`Image download failed (${res.status})`);
  return Buffer.from(await res.arrayBuffer());
}

/** Resize for the web and strip all metadata (EXIF / GPS location). */
const processImage = (buf) =>
  sharp(buf)
    .rotate()
    .resize({ width: MAX_IMAGE_WIDTH, withoutEnlargement: true })
    .flatten({ background: '#ffffff' })
    .jpeg({ quality: 80, mozjpeg: true, progressive: true })
    .toBuffer();

/** Phone-sized copy ("<name>-800.jpg") so mobile and slow connections download about a quarter of the data. */
export const SMALL_WIDTH = 800;
export const smallName = (name) => name.replace(/\.jpg$/, `-${SMALL_WIDTH}.jpg`);
async function writeSmall(target) {
  const small = smallName(target);
  if (existsSync(small)) return;
  const { width = 0 } = await sharp(target).metadata();
  if (width <= SMALL_WIDTH) return; // the photo is already small
  writeFileSync(small, await sharp(target).resize({ width: SMALL_WIDTH }).jpeg({ quality: 72, mozjpeg: true, progressive: true }).toBuffer());
}

// ---------------- existing synced articles ----------------

function readExisting() {
  if (!existsSync(OUT_DIR)) return [];
  return readdirSync(OUT_DIR)
    .filter((f) => f.endsWith('.md'))
    .map((file) => {
      const fm = readFileSync(join(OUT_DIR, file), 'utf8').match(/^---\n([\s\S]*?)\n---/)?.[1] ?? '';
      const get = (k) => {
        const m = fm.match(new RegExp(`^${k}: (.*)$`, 'm'));
        if (!m) return undefined;
        try { return JSON.parse(m[1]); } catch { return m[1]; }
      };
      return { key: file.replace(/\.md$/, ''), gdocId: get('gdocId'), title: get('title') };
    })
    .filter((e) => e.gdocId); // only ever touch files created by this sync
}

function removeArticle(key) {
  rmSync(join(OUT_DIR, `${key}.md`), { force: true });
  rmSync(join(IMG_DIR, key), { recursive: true, force: true });
}

// ---------------- main ----------------

async function main() {
  let token = '';
  let rootId = '';
  let listing;
  const fixtures = new Map();

  if (fixtureDir) {
    const files = [];
    for (const f of readdirSync(fixtureDir).filter((x) => x.endsWith('.json'))) {
      const fx = JSON.parse(readFileSync(join(fixtureDir, f), 'utf8'));
      fixtures.set(fx.file.id, fx);
      if (fx.path) files.push({ ...fx.file, path: fx.path });
    }
    listing = { hasPublishFolder: true, files };
    log(`Fixture mode: ${files.length} file(s) in Publish.`);
  } else {
    const creds = process.env.GOOGLE_SERVICE_ACCOUNT;
    const folderId = process.env.DRIVE_FOLDER_ID;
    if (!creds || !folderId) {
      notice('Google Drive sync is not set up yet (GOOGLE_SERVICE_ACCOUNT secret or DRIVE_FOLDER_ID variable missing). Skipping.');
      return;
    }
    const auth = await getAccessToken(creds);
    token = auth.token;
    log(`Signed in to Google as ${auth.email}`);
    rootId = folderId.trim();
    listing = await listPublished(token, rootId);
    if (!listing.hasPublishFolder) {
      notice(`No "Publish" folder found. Share the articles folder with ${auth.email} (Viewer) and create a "Publish" folder inside it.`);
    }
    log(`Found ${listing.files.length} file(s) in Publish.`);
  }

  const existing = readExisting();
  if (listing.files.length === 0 && existing.length > 0) {
    throw new Error(
      `The Publish folder looks empty (or can't be read), but ${existing.length} article(s) were published from it. ` +
        'Check that the folder is still shared with the service account. Nothing was changed.',
    );
  }

  const problems = [];
  if (rootId) problems.push(...(await syncProfile({ token, rootId, root: ROOT, listChildren, api, log })).problems);
  const keep = new Set();
  const prevKeyOf = (id) => existing.find((e) => e.gdocId === id)?.key;
  const fail = (file, title, reasons) => {
    const prev = prevKeyOf(file.id);
    if (prev) keep.add(prev); // the last good version stays online
    problems.push({ title: title || file.name, reasons });
  };

  // 1. Convert every file in Publish.
  const converted = [];
  for (const file of listing.files) {
    const section = parseSection(file.path[0]);
    if (!file.path.length) {
      fail(file, file.name, ['It is directly inside Publish. Move it into one of the section folders (Politics, Society, …).']);
      continue;
    }
    if (!section) {
      fail(file, file.name, [`"${file.path[0]}" is not a section. Use: Politics, Society, Education & Development, Ground Stories, Ideas & Books.`]);
      continue;
    }
    if (file.mimeType !== GDOC && file.mimeType !== DOCX) {
      fail(file, file.name, ['Only Word files (.docx) and Google Docs can be published.']);
      continue;
    }

    try {
      const images = []; // { name, load: () => Promise<Buffer> }
      let body;
      let tableMeta = {};
      let mainImage;
      if (file.mimeType === DOCX) {
        const buffer = fixtureDir
          ? readFileSync(fixtures.get(file.id).docxPath)
          : await api(token, `https://www.googleapis.com/drive/v3/files/${file.id}?alt=media&supportsAllDrives=true`, { raw: true });
        body = await convertDocx(buffer, async (data) => {
          const name = `${createHash('sha1').update(data).digest('hex').slice(0, 12)}.jpg`;
          if (!images.some((i) => i.name === name)) images.push({ name, load: async () => data });
          return `${IMG_TOKEN}/${name}`;
        });
      } else {
        const doc = fixtureDir
          ? fixtures.get(file.id).doc
          : await api(token, `https://docs.googleapis.com/v1/documents/${file.id}?suggestionsViewMode=PREVIEW_WITHOUT_SUGGESTIONS`);
        const r = convertDoc(doc, { imageBase: IMG_TOKEN });
        body = r.body;
        tableMeta = r.tableMeta;
        mainImage = r.mainImage;
        for (const img of r.images) images.push({ name: fileNameFor(img.objectId), load: () => downloadImage(token, img.contentUri) });
      }
      const built = buildArticle({ body, tableMeta, mainImage, createdTime: file.createdTime });
      if (built.errors.length) {
        fail(file, built.article.title, built.errors);
        continue;
      }
      converted.push({
        file,
        section: built.tableSection ?? section,
        group: file.path.length >= 2 ? file.path[file.path.length - 1] : undefined,
        tableSlug: built.tableSlug,
        built,
        images,
      });
    } catch (e) {
      warn(`Could not read file ${file.id}: ${e.message}`);
      fail(file, file.name, ['The file could not be read. It will be retried on the next check.']);
    }
  }

  // 2. Web addresses. English and Marathi versions share one, so they link to each other:
  //    a per-article folder name > same section folder + same date > own title.
  for (const c of converted) {
    const { article } = c.built;
    if (c.tableSlug) c.slug = c.tableSlug;
    else if (c.group && slugify(c.group).length >= 3) c.slug = slugify(c.group);
    else if (article.lang === 'en') c.slug = slugify(article.title);
  }
  for (const c of converted.filter((x) => !x.slug)) {
    const partner = converted.filter(
      (o) => o !== c && o.slug && o.built.article.lang !== c.built.article.lang &&
        o.file.path.join('/') === c.file.path.join('/') && o.built.article.date === c.built.article.date,
    );
    c.slug = partner.length === 1
      ? partner[0].slug
      : slugify(c.file.name.replace(/\.[a-z]+$/i, '')) || `article-${c.file.id.slice(-8).toLowerCase()}`;
  }

  // 3. Write articles and photos.
  const used = new Map();
  const written = [];
  for (const c of converted) {
    const { article } = c.built;
    const key = `${article.lang}-${c.slug}`;
    if (used.has(key)) {
      fail(c.file, article.title, [`Another ${article.lang === 'mr' ? 'Marathi' : 'English'} article ("${used.get(key)}") would get the same web address. Put each article in its own folder.`]);
      continue;
    }

    const imgFolder = join(IMG_DIR, key);
    let imageFailed = false;
    mkdirSync(imgFolder, { recursive: true });
    for (const img of c.images) {
      const target = join(imgFolder, img.name);
      try {
        // Names are stable, so unchanged photos are not reprocessed.
        if (!existsSync(target)) writeFileSync(target, await processImage(await img.load()));
        await writeSmall(target);
      } catch (e) {
        imageFailed = true;
        warn(`A photo in "${article.title}" failed: ${e.message}`);
      }
    }
    if (imageFailed) {
      fail(c.file, article.title, ['A photo could not be downloaded. It will be retried on the next check.']);
      continue;
    }
    // Remove photos no longer used by this article.
    const wanted = new Set(c.images.flatMap((i) => [i.name, smallName(i.name)]));
    for (const f of readdirSync(imgFolder)) if (!wanted.has(f)) rmSync(join(imgFolder, f), { force: true });
    if (!c.images.length) rmSync(imgFolder, { recursive: true, force: true });

    const base = `/uploads/gdocs/${key}`;
    const fix = (s) => (s ? s.split(IMG_TOKEN).join(base) : s);
    const fm = toFrontmatter({
      title: article.title,
      slug: c.slug,
      description: article.description,
      date: article.date,
      author: article.author,
      category: c.section,
      lang: article.lang,
      image: fix(article.image),
      imageAlt: article.imageAlt,
      imageCredit: article.imageCredit,
      featured: article.featured || undefined,
      sources: article.sources,
      gdocId: c.file.id,
    });
    mkdirSync(OUT_DIR, { recursive: true });
    writeFileSync(join(OUT_DIR, `${key}.md`), `${fm}\n\n${fix(c.built.body)}`);
    const prev = prevKeyOf(c.file.id);
    if (prev && prev !== key) removeArticle(prev); // web address, language or section changed
    keep.add(key);
    used.set(key, article.title);
    written.push(article.title);
  }

  // 4. Take down articles that are no longer in Publish.
  const toRemove = existing.filter((e) => !keep.has(e.key));
  if (toRemove.length > MAX_REMOVALS && process.env.ALLOW_MASS_UNPUBLISH !== '1') {
    throw new Error(
      `This would take down ${toRemove.length} articles at once (${toRemove.map((e) => e.title).join('; ')}). ` +
        'That looks like a mistake, so nothing was changed. If it is intended, run the workflow by hand with "Allow removing many articles" ticked.',
    );
  }
  for (const e of toRemove) removeArticle(e.key);

  // 5. Public status report: only problems with files placed in Publish. Rewritten only when it changes.
  const prevReport = existsSync(REPORT) ? JSON.parse(readFileSync(REPORT, 'utf8')) : null;
  if (JSON.stringify(prevReport?.problems ?? []) !== JSON.stringify(problems)) {
    mkdirSync(join(ROOT, 'src/data'), { recursive: true });
    writeFileSync(REPORT, `${JSON.stringify({ problems, updatedAt: new Date().toISOString() }, null, 2)}\n`);
  }

  log(`On the site from Drive: ${written.length ? written.join('; ') : 'none'}`);
  log(`Taken down: ${toRemove.length ? toRemove.map((e) => e.title).join('; ') : 'none'}`);
  for (const p of problems) warn(`Not published: "${p.title}": ${p.reasons.join(' ')}`);
}

main().catch((e) => {
  console.error(`::error::${e.message}`);
  process.exit(1);
});
