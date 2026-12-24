// Writes the static HTML mockups into ./html from the screen modules.
import fs from 'node:fs';
import * as d1 from './d1.mjs';
import * as d2 from './d2.mjs';

fs.mkdirSync('html', { recursive: true });
for (const [dir, mod] of [['d1', d1], ['d2', d2]]) {
  for (const [name, screen] of Object.entries(mod.screens)) {
    const { title, body, cls = '' } = screen();
    fs.writeFileSync(`html/${dir}-${name}.html`, `<!doctype html>
<html lang="uk">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<link rel="stylesheet" href="../css/fonts.css">
<link rel="stylesheet" href="../css/base.css">
<link rel="stylesheet" href="../css/${dir}.css">
</head>
<body class="${cls}">
${body}
${body.includes('data-fit') ? '<script src="../lib/fit.js"></script>\n' : ''}</body>
</html>
`);
  }
}
