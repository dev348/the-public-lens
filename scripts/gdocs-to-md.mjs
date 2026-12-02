// Converts a Google Docs API document (documents.get JSON) into Markdown, collecting its photos.
// Article details (title, author, date, sources…) are then read from the Markdown by article-meta.mjs.
//
// Optional: a two-column "details" table at the top (Title, Web address, Language, Date, Author,
// Summary, Main photo, Photo description, Photo credit, Featured). It is only treated as details when
// at least two of its labels are recognised; otherwise it stays in the article as an ordinary table.

import { norm } from './article-meta.mjs';

/** Template placeholders are written in parentheses, e.g. "(paste photo here)". Treat them as empty. */
const cleanValue = (s) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return /^\(.*\)$/.test(t) ? '' : t;
};

const FIELD_LABELS = {
  title: ['title', 'शीर्षक'],
  slug: ['web address', 'slug', 'url', 'वेब पत्ता'],
  lang: ['language', 'भाषा'],
  section: ['section', 'category', 'विभाग'],
  date: ['date', 'publish date', 'तारीख', 'दिनांक'],
  author: ['author', 'लेखक'],
  summary: ['summary', 'short summary', 'description', 'सारांश'],
  image: ['main photo', 'photo', 'image', 'मुख्य फोटो'],
  imageAlt: ['photo description', 'photo caption', 'caption', 'फोटो वर्णन'],
  imageCredit: ['photo credit', 'credit', 'फोटो श्रेय'],
  featured: ['featured', 'feature on home page', 'मुख्य लेख'],
  status: ['status', 'स्थिती'],
};
const LABEL_TO_FIELD = new Map();
for (const [field, labels] of Object.entries(FIELD_LABELS)) for (const l of labels) LABEL_TO_FIELD.set(norm(l), field);

/** "Title / शीर्षक" → 'title' */
function fieldForLabel(label) {
  for (const part of String(label).split('/')) {
    const f = LABEL_TO_FIELD.get(norm(part));
    if (f) return f;
  }
  return LABEL_TO_FIELD.get(norm(label));
}


// ---------- Markdown building ----------

const escapeText = (s) => s.replace(/([\\`*_[\]<>~|])/g, '\\$1');
const escapeLineStart = (s) => s.replace(/^(\s*)(#{1,6}\s|>|[-+]\s|\d+[.)]\s)/, '$1\\$2');
const safeUrl = (u) => String(u).trim().replace(/[\s()<>]/g, (c) => encodeURIComponent(c));
const ORDERED_GLYPHS = new Set(['DECIMAL', 'ZERO_DECIMAL', 'UPPER_ALPHA', 'ALPHA', 'UPPER_ROMAN', 'ROMAN']);

/** Moves leading/trailing whitespace outside of a markdown wrapper. */
function wrap(text, open, close = open) {
  const m = text.match(/^(\s*)([\s\S]*?)(\s*)$/);
  if (!m[2]) return text;
  return `${m[1]}${open}${m[2]}${close}${m[3]}`;
}

export function convertDoc(doc, { imageBase = '/uploads/gdocs/x' } = {}) {
  const images = []; // { objectId, contentUri, alt }
  const imageIds = new Set();
  const footnoteOrder = []; // footnoteIds in order of first reference
  const lists = doc.lists ?? {};

  const registerImage = (objectId, embedded) => {
    const uri = embedded?.imageProperties?.contentUri;
    if (!uri) return undefined;
    if (!imageIds.has(objectId)) {
      imageIds.add(objectId);
      images.push({ objectId, contentUri: uri, alt: (embedded.description || embedded.title || '').trim() });
    }
    return `${imageBase}/${fileNameFor(objectId)}`;
  };

  const inlineImage = (id) => {
    const emb = doc.inlineObjects?.[id]?.inlineObjectProperties?.embeddedObject;
    const src = registerImage(id, emb);
    if (!src) return '';
    const alt = (emb.description || emb.title || '').replace(/[[\]\n]/g, ' ').trim();
    return `![${alt}](${src})`;
  };
  const positionedImage = (id) => {
    const emb = doc.positionedObjects?.[id]?.positionedObjectProperties?.embeddedObject;
    const src = registerImage(id, emb);
    if (!src) return '';
    const alt = (emb.description || emb.title || '').replace(/[[\]\n]/g, ' ').trim();
    return `![${alt}](${src})`;
  };

  /** Plain text of a list of paragraph elements (smart chips included). */
  const plainOf = (elements = []) =>
    elements
      .map((el) =>
        el.textRun ? el.textRun.content
        : el.person ? el.person.personProperties?.name || el.person.personProperties?.email || ''
        : el.richLink ? el.richLink.richLinkProperties?.title || el.richLink.richLinkProperties?.uri || ''
        : el.dateElement ? el.dateElement.dateElementProperties?.displayText || ''
        : '',
      )
      .join('')
      .replace(/\u000b/g, ' ')
      .replace(/\n$/, '');

  /** Inline markdown for a paragraph's elements. `plainStyles` drops bold/italic (used for headings). */
  const inlineOf = (elements = [], { plainStyles = false } = {}) => {
    // 1. Flatten into segments with a style key.
    const segs = [];
    for (const el of elements) {
      if (el.textRun) {
        const st = el.textRun.textStyle ?? {};
        const text = el.textRun.content.replace(/\n$/, '');
        if (!text) continue;
        segs.push({
          text,
          link: st.link?.url ? safeUrl(st.link.url) : undefined,
          bold: !plainStyles && !!st.bold,
          italic: !plainStyles && !!st.italic,
          strike: !!st.strikethrough,
          sup: st.baselineOffset === 'SUPERSCRIPT',
          sub: st.baselineOffset === 'SUBSCRIPT',
        });
      } else if (el.footnoteReference) {
        const id = el.footnoteReference.footnoteId;
        if (!footnoteOrder.includes(id)) footnoteOrder.push(id);
        segs.push({ raw: `[^${footnoteOrder.indexOf(id) + 1}]` });
      } else if (el.inlineObjectElement) {
        const md = inlineImage(el.inlineObjectElement.inlineObjectId);
        if (md) segs.push({ raw: `\n\n${md}\n\n` });
      } else if (el.person) {
        segs.push({ text: el.person.personProperties?.name || el.person.personProperties?.email || '' });
      } else if (el.richLink) {
        const p = el.richLink.richLinkProperties ?? {};
        segs.push({ text: p.title || p.uri || '', link: p.uri ? safeUrl(p.uri) : undefined });
      } else if (el.dateElement) {
        segs.push({ text: el.dateElement.dateElementProperties?.displayText || '' });
      }
    }

    // 2. Emit, grouping consecutive segments that share a link.
    let out = '';
    for (let i = 0; i < segs.length; ) {
      const s = segs[i];
      if (s.raw !== undefined) { out += s.raw; i++; continue; }
      const link = s.link;
      let inner = '';
      while (i < segs.length && segs[i].raw === undefined && segs[i].link === link) {
        // merge runs with the same style
        const a = segs[i];
        let text = a.text;
        i++;
        while (
          i < segs.length && segs[i].raw === undefined && segs[i].link === link &&
          segs[i].bold === a.bold && segs[i].italic === a.italic && segs[i].strike === a.strike &&
          segs[i].sup === a.sup && segs[i].sub === a.sub
        ) { text += segs[i].text; i++; }
        let md = escapeText(text).replace(/\u000b/g, '<br>');
        if (a.sup) md = wrap(md, '<sup>', '</sup>');
        if (a.sub) md = wrap(md, '<sub>', '</sub>');
        if (a.strike) md = wrap(md, '~~');
        if (a.italic) md = wrap(md, '*');
        if (a.bold) md = wrap(md, '**');
        inner += md;
      }
      out += link ? wrap(inner, '[', `](${link})`) : inner;
    }
    return out;
  };

  // ---------- walk the document ----------
  const content = doc.body?.content ?? [];
  // The first table is the details table only if at least two of its labels are known fields.
  const firstTable = content.findIndex((el) => el.table);
  const labelOf = (row) =>
    ((row.tableCells ?? [])[0]?.content ?? []).map((c) => (c.paragraph ? plainOf(c.paragraph.elements) : '')).join(' ');
  const knownLabels = firstTable === -1 ? 0
    : (content[firstTable].table.tableRows ?? []).filter((r) => fieldForLabel(labelOf(r))).length;
  const metaIndex = knownLabels >= 2 ? firstTable : -1;
  const meta = {};
  let mainImage;

  if (metaIndex !== -1) {
    for (const row of content[metaIndex].table.tableRows ?? []) {
      const [labelCell, valueCell] = row.tableCells ?? [];
      if (!labelCell || !valueCell) continue;
      const label = (labelCell.content ?? []).map((c) => (c.paragraph ? plainOf(c.paragraph.elements) : '')).join(' ');
      const field = fieldForLabel(label);
      if (!field) continue;
      const paras = (valueCell.content ?? []).filter((c) => c.paragraph).map((c) => c.paragraph);
      if (field === 'image') {
        for (const p of paras) {
          for (const el of p.elements ?? []) {
            if (el.inlineObjectElement && !mainImage) {
              const id = el.inlineObjectElement.inlineObjectId;
              mainImage = registerImage(id, doc.inlineObjects?.[id]?.inlineObjectProperties?.embeddedObject);
            }
          }
          for (const id of p.positionedObjectIds ?? []) {
            if (!mainImage) mainImage = registerImage(id, doc.positionedObjects?.[id]?.positionedObjectProperties?.embeddedObject);
          }
        }
        continue;
      }
      meta[field] = cleanValue(paras.map((p) => plainOf(p.elements)).join(' '));
    }
  }

  // Body (everything except the details table)
  const blocks = []; // { kind: 'li' | 'block' | 'gap', text }
  const bodyEls = metaIndex === -1 ? content : content.filter((_, i) => i !== metaIndex);

  for (const el of bodyEls) {
    if (el.table) {
      const rows = (el.table.tableRows ?? []).map((r) =>
        (r.tableCells ?? []).map((c) =>
          (c.content ?? [])
            .filter((x) => x.paragraph)
            .map((x) => inlineOf(x.paragraph.elements).trim())
            .filter(Boolean)
            .join('<br>'),
        ),
      );
      if (rows.length) {
        const cols = Math.max(...rows.map((r) => r.length));
        const line = (r) => `| ${Array.from({ length: cols }, (_, i) => r[i] ?? '').join(' | ')} |`;
        blocks.push({ kind: 'block', text: [line(rows[0]), line(Array(cols).fill('---')), ...rows.slice(1).map(line)].join('\n') });
      }
      continue;
    }
    const p = el.paragraph;
    if (!p) continue;
    const plain = plainOf(p.elements).trim();

    // Hint lines starting with ✎ are never published.
    if (plain.startsWith('✎')) continue;
    // An empty line in the Doc ends a list, so a following list starts fresh.
    if (!plain && !(p.elements ?? []).some((e) => e.inlineObjectElement || e.horizontalRule) && !(p.positionedObjectIds ?? []).length) {
      blocks.push({ kind: 'gap', text: '' });
      continue;
    }

    const style = p.paragraphStyle?.namedStyleType ?? 'NORMAL_TEXT';
    const hasHr = (p.elements ?? []).some((e) => e.horizontalRule);
    if (hasHr && !plain) { blocks.push({ kind: 'block', text: '---' }); continue; }

    const positioned = (p.positionedObjectIds ?? []).map(positionedImage).filter(Boolean);

    if (/^HEADING_|^TITLE$|^SUBTITLE$/.test(style)) {
      const text = inlineOf(p.elements, { plainStyles: true }).replace(/\s+/g, ' ').trim();
      if (text) {
        const level = style === 'TITLE' || style === 'HEADING_1' ? 1
          : style === 'HEADING_2' || style === 'SUBTITLE' ? 2 : style === 'HEADING_3' ? 3 : 4;
        blocks.push({ kind: 'block', text: `${'#'.repeat(level)} ${text}` });
      }
    } else if (p.bullet) {
      const level = p.bullet.nestingLevel ?? 0;
      const glyph = lists[p.bullet.listId]?.listProperties?.nestingLevels?.[level]?.glyphType;
      const marker = ORDERED_GLYPHS.has(glyph) ? '1.' : '-';
      const text = inlineOf(p.elements).trim();
      if (text) blocks.push({ kind: 'li', text: `${'   '.repeat(level)}${marker} ${text}` });
    } else {
      let text = inlineOf(p.elements).trim();
      if (text) {
        text = escapeLineStart(text);
        const indent = p.paragraphStyle?.indentStart?.magnitude ?? 0;
        if (indent >= 18) text = text.split('\n').map((l) => (l.trim() ? `> ${l}` : '>')).join('\n');
        blocks.push({ kind: 'block', text });
      }
    }
    for (const img of positioned) blocks.push({ kind: 'block', text: img });
  }

  let body = '';
  let prev;
  for (const b of blocks) {
    if (b.kind === 'gap') { prev = b; continue; }
    if (body) body += b.kind === 'li' && prev?.kind === 'li' ? '\n' : '\n\n';
    body += b.text;
    prev = b;
  }

  // Footnotes
  if (footnoteOrder.length) {
    const defs = footnoteOrder.map((id, i) => {
      const fn = doc.footnotes?.[id];
      const text = (fn?.content ?? [])
        .filter((c) => c.paragraph)
        .map((c) => inlineOf(c.paragraph.elements).trim())
        .filter(Boolean)
        .join(' ');
      return `[^${i + 1}]: ${text || ' '}`;
    });
    body += `\n\n${defs.join('\n')}`;
  }
  body = body.replace(/\n{3,}/g, '\n\n').trim() + '\n';

  return { body, images, tableMeta: meta, mainImage };
}

/** Deterministic file name for an embedded image id like "kix.abc123". */
export function fileNameFor(objectId) {
  return `${String(objectId).replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-+|-+$/g, '')}.jpg`;
}

/** Serialises frontmatter as YAML using JSON-style quoted strings (always valid YAML). */
export function toFrontmatter(data) {
  const lines = ['---'];
  const q = (v) => JSON.stringify(String(v));
  for (const [k, v] of Object.entries(data)) {
    if (v === undefined || v === null || v === '') continue;
    if (Array.isArray(v)) {
      if (!v.length) continue;
      lines.push(`${k}:`);
      for (const item of v) {
        const entries = Object.entries(item).filter(([, x]) => x !== undefined && x !== '');
        entries.forEach(([ik, iv], i) => lines.push(`${i === 0 ? '  - ' : '    '}${ik}: ${q(iv)}`));
      }
    } else if (typeof v === 'boolean') {
      lines.push(`${k}: ${v}`);
    } else {
      lines.push(`${k}: ${q(v)}`);
    }
  }
  lines.push('---');
  return lines.join('\n');
}
