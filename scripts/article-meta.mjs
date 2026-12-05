// Reads an article's details (title, author, date, language, summary, main photo, sources)
// from the Markdown of a document written the way Mithila writes:
//
//   Title (a heading, or a bold line)
//   [photo]
//   Author name
//   Date
//   Article text … (subheadings, quotes, photos)
//   References / Sources / संदर्भ
//   one source per paragraph
//
// An optional details table at the top (see gdocs-to-md.mjs) overrides anything detected here.

import { readFileSync } from 'node:fs';

const CATEGORIES = JSON.parse(readFileSync(new URL('../src/lib/categories.json', import.meta.url), 'utf8'));

// ---------------- text helpers ----------------

const DEVANAGARI_DIGITS = '०१२३४५६७८९';
export const toAsciiDigits = (s) => String(s ?? '').replace(/[०-९]/g, (d) => String(DEVANAGARI_DIGITS.indexOf(d)));
export const norm = (s) =>
  toAsciiDigits(s)
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
    .trim();

/** Markdown → plain text (good enough for detection and summaries). */
export function plain(md) {
  return String(md ?? '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]*)\]\(([^)]*)\)/g, '$1')
    .replace(/<\/?(sup|sub|br|u|s)\s*\/?>/gi, '')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s{0,3}>\s?/gm, '')
    .replace(/(\*\*|__|~~)/g, '')
    .replace(/(^|\W)[*_](\S[^*_]*?)[*_](?=\W|$)/g, '$1$2')
    .replace(/\\([\\`*_[\]<>~|#.!()+-])/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

const isImageBlock = (b) => /^(\*\*)?!\[[^\]]*\]\([^)]+\)(\*\*)?$/.test(b.trim());
const imageSrc = (b) => b.match(/!\[[^\]]*\]\(([^)\s]+)/)?.[1];
const isHeading = (b) => /^#{1,6}\s/.test(b);
const isAllBold = (b) => /^\*\*[^*][\s\S]*\*\*$/.test(b.trim()) && !b.trim().slice(2, -2).includes('**');
const isList = (b) => /^(\s*[-+*]\s|\s*\d+[.)]\s)/.test(b);

// ---------------- field parsers ----------------

export function parseSection(value) {
  const v = norm(value);
  if (!v) return undefined;
  for (const [slug, c] of Object.entries(CATEGORIES)) {
    if ([slug, slug.replace(/-/g, ' '), c.en, c.mr].map(norm).includes(v)) return slug;
  }
  // e.g. "Politics / राजकारण", "1. Ground Stories"
  const stripped = v.replace(/^\d+\s*/, '');
  for (const [slug, c] of Object.entries(CATEGORIES)) {
    if ([c.en, c.mr, slug.replace(/-/g, ' ')].some((o) => stripped.startsWith(norm(o)) || norm(o).startsWith(stripped))) return slug;
  }
  return undefined;
}

export function parseLang(value) {
  return /^(mr|mar|marathi|मराठी)/.test(norm(value)) ? 'mr' : 'en';
}

const MONTHS = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
  जानेवारी: 1, फेब्रुवारी: 2, मार्च: 3, एप्रिल: 4, मे: 5, जून: 6, जुलै: 7, ऑगस्ट: 8, सप्टेंबर: 9, ऑक्टोबर: 10, नोव्हेंबर: 11, डिसेंबर: 12,
};
const monthOf = (w) => {
  const k = String(w).toLowerCase().replace(/\.$/, '');
  return MONTHS[k] ?? MONTHS[k.slice(0, 3)];
};
const pad = (n) => String(n).padStart(2, '0');
const validYmd = (y, m, d) => {
  if (!m) return undefined;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d ? `${y}-${pad(m)}-${pad(d)}` : undefined;
};

/** 2026-12-01 · 1/12/2026 (day first) · 1st December 2026 · December 1, 2026 · १ डिसेंबर २०२६ */
export function parseDate(value) {
  const v = toAsciiDigits(value).trim().toLowerCase().replace(/[,]/g, ' ').replace(/\s+/g, ' ');
  if (!v || v.length > 40) return undefined;
  let m;
  if ((m = v.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/))) return validYmd(+m[1], +m[2], +m[3]);
  if ((m = v.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/))) return validYmd(+m[3], +m[2], +m[1]);
  if ((m = v.match(/^(\d{1,2})(?:st|nd|rd|th)?\s+([\p{L}\p{M}]+)\.?\s+(\d{4})$/u))) return validYmd(+m[3], monthOf(m[2]), +m[1]);
  if ((m = v.match(/^([\p{L}\p{M}]+)\.?\s+(\d{1,2})(?:st|nd|rd|th)?\s+(\d{4})$/u))) return validYmd(+m[3], monthOf(m[1]), +m[2]);
  return undefined;
}

export function slugify(value, max = 60) {
  let s = String(value ?? '')
    .toLowerCase()
    .replace(/['’]/g, '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (s.length > max) s = s.slice(0, max).replace(/-[^-]*$/, '');
  return s;
}

const looksLikeName = (t) => {
  const s = t.replace(/^(by|लेखक|लेखिका)\s*[:\-]?\s*/i, '').trim();
  const words = s.split(/\s+/);
  return s.length >= 3 && words.length <= 6 && !/[0-9०-९]/.test(s) && !/[.?!:;,"“”()]/.test(s);
};

const REFERENCE_HEADINGS = new Set(
  ['references', 'reference', 'sources', 'source', 'bibliography', 'works cited', 'संदर्भ', 'संदर्भ सूची', 'संदर्भसूची', 'स्रोत'].map(norm),
);
const isReferencesHeading = (b) => {
  const t = plain(b).replace(/[:：]\s*$/, '');
  return t.length <= 40 && t.split('/').every((p) => REFERENCE_HEADINGS.has(norm(p)));
};

/** Splits one reference paragraph into { title, url }. Handles links broken over two lines. */
function parseSource(block) {
  const text = block.trim();
  let url;
  const link = text.match(/\[([^\]]*)\]\(([^)\s]+)\)(\S*)/);
  if (link) {
    const tail = link[3] && !/^[),.;]/.test(link[3]) ? link[3].replace(/\\(.)/g, '$1') : '';
    url = link[2] + tail;
  }
  const title = plain(text.replace(/\[([^\]]*)\]\(([^)\s]+)\)\S*/g, '').replace(/<https?:\/\/[^>]+>/g, ''))
    .replace(/https?:\/\/\S+/g, '')
    .replace(/\s*[:\-–]\s*$/, '')
    .trim();
  if (!url) url = text.match(/<(https?:\/\/[^>]+)>/)?.[1] ?? plain(text).match(/https?:\/\/\S+/)?.[0];
  return { title: title || url || plain(text), url };
}

// ---------------- main ----------------

/**
 * @param {object} o
 * @param {string} o.body       Markdown of the whole document (after any details table)
 * @param {object} [o.tableMeta] values from an optional details table
 * @param {string} [o.mainImage] main photo from the details table
 * @param {string} [o.createdTime] Drive createdTime, used when no date is found
 */
export function buildArticle({ body, tableMeta = {}, mainImage, createdTime }) {
  let blocks = body.split(/\n{2,}/).map((b) => b.replace(/\s+$/, '')).filter((b) => plain(b) || isImageBlock(b));
  const errors = [];
  let title = tableMeta.title || '';
  let author = tableMeta.author || '';
  let date = parseDate(tableMeta.date);
  let image = mainImage;
  let imageAlt = tableMeta.imageAlt || '';

  // Title: first heading, or a first line that is all bold / short.
  if (!title && blocks.length) {
    const first = blocks[0];
    const p = plain(first);
    if (isHeading(first) || isAllBold(first) || (p.length <= 160 && !/[.?!।]$/.test(p) && blocks.length > 1)) {
      title = p;
      blocks.shift();
    }
  } else if (title && blocks.length && norm(plain(blocks[0])) === norm(title)) {
    blocks.shift(); // title repeated as the first line
  }

  // Header zone: photo, author and date lines directly under the title (any order).
  for (let i = 0; i < 5 && blocks.length; i++) {
    const b = blocks[0];
    const p = plain(b);
    if (isImageBlock(b)) {
      if (!image) image = imageSrc(b);
      if (image === imageSrc(b)) {
        // Word's "Alt Text" on the photo becomes its description for screen readers.
        if (!imageAlt) imageAlt = (b.match(/!\[([^\]]*)\]/)?.[1] || '').trim();
        blocks.shift();
        continue;
      }
      break;
    }
    if (p.length > 80) break;
    const d = parseDate(p);
    if (d) { if (!date) date = d; blocks.shift(); continue; }
    if (!author && looksLikeName(p)) { author = p.replace(/^(by|लेखक|लेखिका)\s*[:\-]?\s*/i, '').trim(); blocks.shift(); continue; }
    break;
  }

  // Sources: everything after a "References / Sources / संदर्भ" line.
  const sources = [];
  const refIndex = blocks.findIndex(isReferencesHeading);
  if (refIndex !== -1) {
    for (const b of blocks.slice(refIndex + 1)) {
      const t = b.trim();
      if (!t || /^\|?\s*page\s*\|?$/i.test(plain(t))) continue;
      // A line with no spaces continues the previous source (a link broken over two lines).
      if (sources.length && !/\s/.test(plain(t)) && !/^https?:/.test(plain(t))) {
        const prev = sources[sources.length - 1];
        const extra = plain(t).replace(/^<|>$/g, '');
        if (prev.url) prev.url += extra; else prev.title += extra;
        continue;
      }
      const parsed = parseSource(t);
      // "…Retrieved from:" followed by the link on its own line → one source.
      const prev = sources[sources.length - 1];
      if (prev && !prev.url && parsed.url && /^(https?:|<https?:)/.test(plain(t))) {
        prev.url = parsed.url;
        continue;
      }
      sources.push(parsed);
    }
    blocks = blocks.slice(0, refIndex);
  }

  // Body clean-up: the page title is the only h1; short all-bold lines become subheadings.
  blocks = blocks.map((b) => {
    if (/^#\s/.test(b)) return `#${b}`;
    if (isAllBold(b) && plain(b).length <= 100 && !/[.?!।:]$/.test(plain(b))) return `## ${plain(b)}`;
    return b.replace(/^\*\*(!\[[^\]]*\]\([^)]+\))\*\*$/, '$1');
  });

  const text = plain(blocks.join('\n'));
  const devanagari = (`${title} ${text}`.match(/[ऀ-ॿ]/g) ?? []).length;
  const latin = (`${title} ${text}`.match(/[A-Za-z]/g) ?? []).length;
  const lang = tableMeta.lang ? parseLang(tableMeta.lang) : /[ऀ-ॿ]/.test(title) || devanagari > latin ? 'mr' : 'en';

  let description = tableMeta.summary || '';
  if (!description) {
    const firstPara = blocks.find((b) => !isHeading(b) && !isImageBlock(b) && !isList(b) && !/^>|^\|/.test(b) && plain(b).length > 40);
    if (firstPara) {
      const p = plain(firstPara);
      description = p.length <= 220 ? p : `${p.slice(0, 220).replace(/\s+\S*$/, '')}…`;
    }
  }

  if (!date && createdTime) date = String(createdTime).slice(0, 10);
  if (!title) errors.push('No title found. Start the document with the title as a heading or in bold.');
  if (!text) errors.push('The article text is empty.');

  return {
    errors,
    article: {
      title,
      description,
      date,
      author: author || (lang === 'mr' ? 'मिथिला मनोहर राऊत' : 'Mithila Manohar Raut'),
      lang,
      image,
      imageAlt,
      imageCredit: tableMeta.imageCredit || undefined,
      featured: /^(yes|y|true|हो|होय)/i.test(norm(tableMeta.featured)),
      sources,
    },
    body: `${blocks.join('\n\n').replace(/\n{3,}/g, '\n\n').trim()}\n`,
    tableSlug: tableMeta.slug ? slugify(tableMeta.slug) : undefined,
    tableSection: tableMeta.section ? parseSection(tableMeta.section) : undefined,
  };
}
