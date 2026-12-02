// Converts a Word (.docx) file to Markdown, collecting its photos.
import mammoth from 'mammoth';
import TurndownService from 'turndown';
import turndownGfm from 'turndown-plugin-gfm';

const STYLE_MAP = [
  "p[style-name='Title'] => h1:fresh",
  "p[style-name='Subtitle'] => h2:fresh",
  "p[style-name='Quote'] => blockquote > p:fresh",
  "p[style-name='Intense Quote'] => blockquote > p:fresh",
  "p[style-name='Caption'] => p > em:fresh",
];

function makeTurndown() {
  const td = new TurndownService({
    headingStyle: 'atx',
    bulletListMarker: '-',
    emDelimiter: '*',
    strongDelimiter: '**',
    codeBlockStyle: 'fenced',
  });
  td.use(turndownGfm.gfm);
  // Word bookmarks become empty anchors: keep only their text.
  td.addRule('anchorWithoutHref', {
    filter: (n) => n.nodeName === 'A' && !n.getAttribute('href'),
    replacement: (content) => content,
  });
  // Footnote references: <sup><a href="#footnote-1">[1]</a></sup> → [^1]
  td.addRule('footnoteRef', {
    filter: (n) => n.nodeName === 'SUP' && !!n.querySelector?.('a[href^="#footnote-"]'),
    replacement: (content, n) => {
      const m = n.querySelector('a').getAttribute('href').match(/footnote-(\d+)/);
      return m ? `[^${m[1]}]` : content;
    },
  });
  // Footnote text: <li id="footnote-1">…<a href="#footnote-ref-1">↑</a></li> → [^1]: …
  td.addRule('footnoteItem', {
    filter: (n) => n.nodeName === 'LI' && /^footnote-\d+$/.test(n.getAttribute('id') || ''),
    replacement: (content, n) => {
      const id = n.getAttribute('id').split('-')[1];
      const text = content.replace(/\s*\[↑\]\(#footnote-ref-\d+\)\s*/g, ' ').replace(/\s+/g, ' ').trim();
      return `\n[^${id}]: ${text}\n`;
    },
  });
  td.addRule('footnoteList', {
    filter: (n) => n.nodeName === 'OL' && !!n.querySelector?.('li[id^="footnote-"]'),
    replacement: (content) => `\n\n${content}\n\n`,
  });
  // Superscript ordinals like 1<sup>st</sup> → 1st
  td.addRule('sup', {
    filter: (n) => n.nodeName === 'SUP',
    replacement: (content) => (/^(st|nd|rd|th)$/i.test(content.trim()) ? content.trim() : `<sup>${content}</sup>`),
  });
  return td;
}

/**
 * @param {Buffer} buffer  the .docx file
 * @param {(data: Buffer, contentType: string, altText: string) => Promise<string>} onImage
 *        receives each photo and returns the URL to use for it
 */
export async function convertDocx(buffer, onImage) {
  const { value: html } = await mammoth.convertToHtml(
    { buffer },
    {
      styleMap: STYLE_MAP,
      convertImage: mammoth.images.imgElement(async (image) => {
        const alt = (image.altText || '').trim();
        return { src: await onImage(await image.read(), image.contentType, alt), alt };
      }),
    },
  );
  const md = makeTurndown()
    .turndown(html)
    .replace(/\*\*(!\[[^\]]*\]\([^)]+\))\*\*/g, '$1') // photo wrapped in bold
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n');
  return md.trim() + '\n';
}
