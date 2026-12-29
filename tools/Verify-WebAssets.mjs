import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(fileURLToPath(new URL('..', import.meta.url)));
const web = join(root, 'Web');
const requiredFiles = [
  'index.html',
  'styles.css',
  'app.js',
  'reader.js',
  'brand-icon.png',
  'vendor/pdf.min.mjs',
  'vendor/pdf.worker.min.mjs',
  'vendor/pdf-lib.esm.js',
  'vendor/cmaps/LICENSE',
  'vendor/standard_fonts/LiberationSans-Regular.ttf',
  'vendor/wasm/jbig2.wasm',
  'vendor/wasm/jbig2_nowasm_fallback.js',
  'vendor/wasm/openjpeg.wasm',
  'fonts/NotoSansBengali-Variable.ttf',
  'fonts/OFL.txt',
  'licenses/PDFJS-APACHE-2.0.txt',
  'licenses/PDF-LIB-MIT.txt'
];

for (const relative of requiredFiles) {
  const file = join(web, relative);
  const info = await stat(file);
  if (!info.isFile() || info.size === 0) {
    throw new Error(`Missing or empty web asset: ${relative}`);
  }
}

const html = await readFile(join(web, 'index.html'), 'utf8');
const script = await readFile(join(web, 'app.js'), 'utf8');
const styles = await readFile(join(web, 'styles.css'), 'utf8');
const requiredIds = [
  'openBtn', 'saveBtn', 'printBtn', 'editModeButton', 'editModeLabel', 'thumbnailList', 'workspace',
  'readerPages', 'defaultPdfAppBtn', 'pdfCanvas', 'overlayLayer', 'textHitLayer', 'propertiesPanel',
  'pdfPrinterBtn', 'pdfPrinterModal', 'pdfPrinterStatus', 'pdfPrinterRefresh', 'pdfPrinterPreferences',
  'pdfPrinterOptions', 'pdfPrinterPaper', 'pdfPrinterOrientation', 'pdfPrinterOpenAfterSaving', 'pdfPrinterClose',
  'pdfPrinterSaveTest',
  'signatureModal', 'companyModal', 'aboutBtn', 'aboutModal', 'aboutPublisher',
  'aboutCheckForUpdates', 'aboutUpdateStatus', 'aboutUpdateRelease'
];

if (!/<html\s+lang="en">/.test(html) || !/<body\s+data-mode="reader">/.test(html)) {
  throw new Error('The interface must start in English Reader Mode.');
}

for (const id of requiredIds) {
  if (!html.includes(`id="${id}"`)) {
    throw new Error(`index.html is missing #${id}`);
  }
}

const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map((match) => match[1]);
const idSet = new Set(ids);
if (idSet.size !== ids.length) {
  const duplicates = [...idSet].filter((id) => ids.filter((candidate) => candidate === id).length > 1);
  throw new Error(`index.html has duplicate IDs: ${duplicates.join(', ')}`);
}

for (const match of script.matchAll(/\$\("([A-Za-z0-9_-]+)"\)/g)) {
  if (!idSet.has(match[1])) {
    throw new Error(`app.js references missing DOM ID #${match[1]}`);
  }
}

if (!script.includes('pdf.worker.min.mjs') || !script.includes('PDFDocument')) {
  throw new Error('app.js is not wired to the local PDF engines.');
}

if (!styles.includes('font-family: "Noto Sans Bengali"') ||
    !script.includes('"Noto Sans Bengali"')) {
  throw new Error('The bundled Bangla font is not wired to both the UI and exported canvas text.');
}

const [project, packageSource, setupSource] = await Promise.all([
  readFile(join(root, 'CloudCorePdfStudio.csproj'), 'utf8'),
  readFile(join(root, 'Packaging', 'Package.wxs'), 'utf8'),
  readFile(join(root, 'Packaging', 'Setup', 'Bundle.wxs'), 'utf8')
]);
const studioPublisher = project.match(/<Company>\s*([^<]+?)\s*<\/Company>/)?.[1];
const publisherFields = {
  'Assembly Company': studioPublisher,
  'Package Authors': project.match(/<Authors>\s*([^<]+?)\s*<\/Authors>/)?.[1],
  'MSI Manufacturer': packageSource.match(/<Package\b[^>]*\bManufacturer="([^"]+)"/)?.[1],
  'Setup Manufacturer': setupSource.match(/<Bundle\b[^>]*\bManufacturer="([^"]+)"/)?.[1]
};
for (const [field, value] of Object.entries(publisherFields)) {
  if (value !== 'CloudCoreSoft') {
    throw new Error(field + ' must be CloudCoreSoft; found ' + (value ?? 'no value') + '.');
  }
}

const aboutMarkup = html.match(/<dialog\b[^>]*\bid="aboutModal"[^>]*>([\s\S]*?)<\/dialog>/)?.[1];
const aboutPublisher = aboutMarkup?.match(/<p\s+id="aboutPublisher">\s*([^<]+?)\s*<\/p>/)?.[1];
if (aboutPublisher !== 'Publisher: ' + studioPublisher ||
    !/<a\b[^>]*\bhref="https:\/\/cloudcoresoft\.com\/"/.test(aboutMarkup ?? '')) {
  throw new Error('The About dialog must visibly identify CloudCoreSoft as publisher and link to its website.');
}

if (!/<button\b[^>]*\bid="aboutCheckForUpdates"[^>]*>Check for Updates<\/button>/.test(aboutMarkup ?? '') ||
    !/\bid="aboutUpdateStatus"[^>]*\brole="status"/.test(aboutMarkup ?? '') ||
    !/<a\b[^>]*\bid="aboutUpdateRelease"[^>]*\bdata-external\b/.test(aboutMarkup ?? '')) {
  throw new Error('The About dialog is missing accessible update check controls.');
}

console.log('CloudCore PDF Studio web assets verified.');
