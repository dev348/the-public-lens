// Builds an offline test set that mimics Mithila's Drive folder:
//   node scripts/fixtures/make-fixtures.mjs <outDir> [english.docx] [marathi.docx]
//   node scripts/sync-drive.mjs --fixture <outDir>
// Writes test articles into src/content/gdocs/ – delete them afterwards.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const [out, enDocx, mrDocx] = process.argv.slice(2);
if (!out) throw new Error('usage: make-fixtures.mjs <outDir> [english.docx] [marathi.docx]');
mkdirSync(out, { recursive: true });

const run = (content, textStyle = {}) => ({ textRun: { content, textStyle } });
const para = (elements, paragraphStyle = { namedStyleType: 'NORMAL_TEXT' }, extra = {}) => ({
  paragraph: { elements: [...elements, run('\n')], paragraphStyle, ...extra },
});
const text = (t, style) => para([run(t)], style ? { namedStyleType: style } : undefined);
const img = (id) => ({ inlineObjectElement: { inlineObjectId: id } });
const embedded = (uri, description = '') => ({ embeddedObject: { description, imageProperties: { contentUri: uri } } });

// A Google Doc written the same way as her Word files (no template).
const gdoc = {
  body: {
    content: [
      text('Water, wages and the weekly market', 'TITLE'),
      para([img('kix.main')]),
      para([run('Mithila Raut', { italic: true })]),
      text('20/11/2026'),
      text('Every Thursday the market fills by seven in the morning, and prices change by the hour.'),
      para([run('Prices are '), run('not ', { bold: true }), run('fixed', { bold: true, italic: true }), run(' here. Read the '), run('district report', { link: { url: 'https://example.org/report' } }), run('.'), { footnoteReference: { footnoteId: 'fn1' } }]),
      text('What people told us', 'HEADING_2'),
      para([run('"We walk four kilometres for water," said a farmer.')], { namedStyleType: 'NORMAL_TEXT', indentStart: { magnitude: 36, unit: 'PT' } }),
      para([run('Wages fell')], undefined, { bullet: { listId: 'b', nestingLevel: 0 } }),
      para([run('Water prices rose')], undefined, { bullet: { listId: 'b', nestingLevel: 0 } }),
      text(''),
      para([img('kix.body')]),
      text('References'),
      para([run('District water report 2026', { link: { url: 'https://example.org/water' } })]),
      text('Interviews in the village, November 2026'),
    ],
  },
  footnotes: { fn1: { content: [text('Prices checked at three stalls.')] } },
  lists: { b: { listProperties: { nestingLevels: [{ glyphSymbol: '●' }] } } },
  inlineObjects: {
    'kix.main': { inlineObjectProperties: embedded('fixture:2400x1600:1e3157', 'Water tank') },
    'kix.body': { inlineObjectProperties: embedded('fixture:800x600:b48a3e', 'Market stalls') },
  },
};

const GDOC = 'application/vnd.google-apps.document';
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const file = (id, name, mimeType) => ({ id, name, mimeType, modifiedTime: '2026-12-01T10:00:00.000Z', createdTime: '2026-12-01T08:00:00.000Z' });

const fixtures = [
  { file: file('gdoc-water', 'Water and the market', GDOC), path: ['Ground Stories'], doc: gdoc },
  { file: file('gdoc-loose', 'Loose doc', GDOC), path: [], doc: gdoc },
  { file: file('gdoc-sports', 'Wrong section', GDOC), path: ['Sports'], doc: gdoc },
];
if (enDocx) fixtures.push({ file: file('docx-en', 'English article.docx', DOCX), path: ['Society'], docxPath: resolve(enDocx) });
if (mrDocx) fixtures.push({ file: file('docx-mr', 'Marathi article.docx', DOCX), path: ['Society'], docxPath: resolve(mrDocx) });

for (const fx of fixtures) writeFileSync(join(out, `${fx.file.id}.json`), JSON.stringify(fx, null, 2));
console.log(`Wrote ${fixtures.length} fixtures to ${out}`);
