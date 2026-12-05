// Reads Mithila's profile from the "Profile" folder next to "Publish" in her Drive folder:
//
//   Profile/
//     Profile (Google Doc or Word file)   ← a two-column table: label | value
//     photo.jpg                           ← any photo; the newest one is used
//
// Table labels (any order; English or Marathi):
//   Name (English) | Name (Marathi) | Role (English) | Role (Marathi) | About (English) | About (Marathi)
//
// Writes src/data/profile.json and public/uploads/profile/<hash>.jpg. If the folder or a field is
// missing, the previous values stay. Only this folder is read; nothing else in Drive is touched.

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import mammoth from 'mammoth';
import sharp from 'sharp';
import { norm } from './article-meta.mjs';

const GDOC = 'application/vnd.google-apps.document';
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const FOLDER = 'application/vnd.google-apps.folder';
const PROFILE_NAMES = new Set(['profile', 'प्रोफाइल', 'प्रोफाईल', 'माझी माहिती'].map(norm));

const FIELDS = [
  ['name', /^(name|नाव)/],
  ['role', /^(role|title|designation|भूमिका|पद)/],
  ['bio', /^(about|bio|biography|introduction|माहिती|परिचय|ओळख)/],
];
const isMarathiLabel = (l) => /marathi|मराठी/.test(l);
const isEnglishLabel = (l) => /english|इंग्रजी|इंग्लिश/.test(l);
const devanagariShare = (s) => (s.match(/[ऀ-ॿ]/g) || []).length / Math.max(1, s.replace(/\s/g, '').length);

/** Turns table rows ([label, value]) into { name: {en, mr}, role: {...}, bio: {...} }. */
export function readRows(rows) {
  const out = { name: {}, role: {}, bio: {} };
  for (const [rawLabel, rawValue] of rows) {
    const label = norm(rawLabel || '');
    const value = (rawValue || '').replace(/\s+/g, ' ').trim();
    if (!label || !value) continue;
    const field = FIELDS.find(([, re]) => re.test(label))?.[0];
    if (!field) continue;
    const lang = isMarathiLabel(label) ? 'mr' : isEnglishLabel(label) ? 'en' : devanagariShare(value) > 0.5 ? 'mr' : 'en';
    out[field][lang] = value;
  }
  return out;
}

const cellText = (cell) =>
  (cell.content ?? [])
    .flatMap((b) => b.paragraph?.elements ?? [])
    .map((e) => e.textRun?.content ?? '')
    .join(' ');

function rowsFromGoogleDoc(doc) {
  const rows = [];
  for (const block of doc.body?.content ?? []) {
    for (const row of block.table?.tableRows ?? []) {
      const cells = row.tableCells ?? [];
      if (cells.length >= 2) rows.push([cellText(cells[0]), cellText(cells[1])]);
    }
  }
  return rows;
}

async function rowsFromDocx(buffer) {
  const { value: htmlOut } = await mammoth.convertToHtml({ buffer });
  const strip = (s) => s.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
  const rows = [];
  for (const tr of htmlOut.match(/<tr>[\s\S]*?<\/tr>/g) ?? []) {
    const cells = [...tr.matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/g)].map((m) => strip(m[1]));
    if (cells.length >= 2) rows.push([cells[0], cells[1]]);
  }
  return rows;
}

/**
 * @returns {Promise<{ problems: {title: string, reasons: string[]}[] }>}
 */
export async function syncProfile({ token, rootId, root, listChildren, api, log }) {
  const problems = [];
  const DATA = join(root, 'src/data/profile.json');
  const PHOTO_DIR = join(root, 'public/uploads/profile');

  const top = await listChildren(token, rootId);
  const folder = top.find((f) => f.mimeType === FOLDER && PROFILE_NAMES.has(norm(f.name)));
  if (!folder) {
    log('No "Profile" folder found; the profile on the site is unchanged.');
    return { problems };
  }
  const files = await listChildren(token, folder.id);
  const prev = existsSync(DATA) ? JSON.parse(readFileSync(DATA, 'utf8')) : {};
  const next = structuredClone(prev);

  // Details from the first document in the folder.
  const doc = files.find((f) => f.mimeType === GDOC || f.mimeType === DOCX);
  if (doc) {
    try {
      const rows =
        doc.mimeType === GDOC
          ? rowsFromGoogleDoc(await api(token, `https://docs.googleapis.com/v1/documents/${doc.id}`))
          : await rowsFromDocx(await api(token, `https://www.googleapis.com/drive/v3/files/${doc.id}?alt=media&supportsAllDrives=true`, { raw: true }));
      const read = readRows(rows);
      for (const field of ['name', 'role', 'bio']) next[field] = { ...(prev[field] ?? {}), ...read[field] };
      if (!read.name.en && !read.name.mr) {
        problems.push({ title: `Profile: ${doc.name}`, reasons: ['No name found. Keep the two-column table (label | value) with a "Name (English)" row.'] });
      }
    } catch (e) {
      problems.push({ title: `Profile: ${doc.name}`, reasons: [`Could not be read (${e.message.slice(0, 120)}). The previous profile stays on the site.`] });
    }
  }

  // Photo: the newest image in the folder, cropped square around the face/subject, metadata removed.
  const photo = files
    .filter((f) => f.mimeType?.startsWith('image/'))
    .sort((a, b) => (b.modifiedTime ?? '').localeCompare(a.modifiedTime ?? ''))[0];
  if (photo) {
    try {
      const name = `${createHash('sha1').update(`${photo.id}:${photo.modifiedTime}`).digest('hex').slice(0, 12)}.jpg`;
      const target = join(PHOTO_DIR, name);
      if (!existsSync(target)) {
        const buf = await api(token, `https://www.googleapis.com/drive/v3/files/${photo.id}?alt=media&supportsAllDrives=true`, { raw: true });
        const out = await sharp(buf)
          .rotate()
          .resize(400, 400, { fit: 'cover', position: sharp.strategy.attention })
          .flatten({ background: '#ffffff' })
          .jpeg({ quality: 82, mozjpeg: true, progressive: true })
          .toBuffer();
        mkdirSync(PHOTO_DIR, { recursive: true });
        writeFileSync(target, out);
      }
      for (const f of readdirSync(PHOTO_DIR)) if (f !== name) rmSync(join(PHOTO_DIR, f), { force: true });
      next.photo = `/uploads/profile/${name}`;
    } catch (e) {
      problems.push({ title: `Profile photo: ${photo.name}`, reasons: ['Could not be read. Use a JPG or PNG photo. The previous photo stays on the site.'] });
    }
  } else if (prev.photo) {
    // Photo removed from the folder: go back to initials.
    rmSync(PHOTO_DIR, { recursive: true, force: true });
    next.photo = null;
  }

  if (JSON.stringify(next) !== JSON.stringify(prev)) {
    mkdirSync(join(root, 'src/data'), { recursive: true });
    writeFileSync(DATA, `${JSON.stringify(next, null, 2)}\n`);
    log('Profile updated from Drive.');
  } else {
    log('Profile unchanged.');
  }
  return { problems };
}
