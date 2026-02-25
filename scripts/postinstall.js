/**
 * Post-install script: verifies that pdf.js module files exist.
 * The app loads pdf.js directly from node_modules via custom protocol,
 * so no file copying is needed — this just validates the installation.
 */
const fs = require('fs');
const path = require('path');

const pdfjsBuild = path.join(
  __dirname,
  '..',
  'node_modules',
  'pdfjs-dist',
  'build'
);

const requiredFiles = ['pdf.mjs', 'pdf.worker.mjs'];

let ok = true;
for (const file of requiredFiles) {
  const filePath = path.join(pdfjsBuild, file);
  if (!fs.existsSync(filePath)) {
    console.warn(`[postinstall] WARNING: Missing ${file} at ${filePath}`);
    ok = false;
  }
}

if (ok) {
  console.log('[postinstall] pdf.js module files verified.');
} else {
  console.warn(
    '[postinstall] Some pdf.js files are missing. PDF import may not work.'
  );
}
