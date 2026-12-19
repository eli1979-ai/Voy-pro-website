// Expand the existing Prague presentation in the published static pages.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const destinations = [
  ['vienna', 'Truete', 'Schonbrunn_Palace.jpg'],
  ['lisbon', 'Szilas', 'Torre_de_Belém_2006-01-03_Lisbon_09.jpg'],
  ['athens', 'Jebulon', 'Acropolis_Parthenon_Athens_Greece.jpg'],
];

const labels = [
  ['Czechia', 'Prague', ['Austria','Vienna'], ['Portugal','Lisbon'], ['Greece','Athens']],
  ['צ׳כיה', 'פראג', ['אוסטריה','וינה'], ['פורטוגל','ליסבון'], ['יוון','אתונה']],
  ['Csehország', 'Prága', ['Ausztria','Bécs'], ['Portugália','Lisszabon'], ['Görögország','Athén']],
  ['Chequia', 'Praga', ['Austria','Viena'], ['Portugal','Lisboa'], ['Grecia','Atenas']],
  ['Chéquia', 'Praga', ['Áustria','Viena'], ['Portugal','Lisboa'], ['Grécia','Atenas']],
];

function localize(template, row, index) {
  const [country, city] = row[index + 2];
  return template.replaceAll(row[0], country).replaceAll(row[1], city)
    .replaceAll('prágai', ['bécsi','lisszaboni','athéni'][index])
    .replaceAll('destination-card--prague', 'destination-card--' + destinations[index][0]);
}

function render(html) {
  // Include nested status badges and the translated footer templates on Manage.
  html = html.replace(/<span\b[^<>]*>[^<>]*(?:Prague|Prága|פראג|Praga)[^<>]*(?:<small>[^<]*<\/small>)?<\/span>/giu, (span, offset) => {
    if (span.includes('tour-duration')) return span;
    const row = labels.find(([country]) => span.includes(country));
    if (!row) return span;
    const separator = html.slice(0, offset).match(/<br\s*\/?\s*>\s*$/i)?.[0] || '';
    return [span, ...destinations.map((_, i) => localize(span, row, i))].join(separator);
  });
  return html.replace(/<article\b[^>]*\bdestination-card--prague\b[^>]*>[\s\S]*?<\/article>/gi, card => {
    const row = labels.find(([country]) => card.includes(country));
    if (!row) throw Error('Missing destination card translation');
    return [card, ...destinations.map((_, i) => localize(card, row, i))].join('\n');
  }).replace(/(<p class="destination-photo-credits">[\s\S]*?)(<\/p>)/g, (_, credits, end) => {
    const lang = html.match(/<html\b[^>]*\blang=["']([^"'-]+)/i)?.[1]?.toLowerCase();
    const row = labels[['en','he','hu','es','pt'].indexOf(lang)];
    if (!row) throw Error('Missing photo credit translation');
    const links = destinations.map(([, author, file], i) =>
      '<a href="https://commons.wikimedia.org/wiki/File:' + encodeURIComponent(file) + '" target="_blank" rel="noopener noreferrer">' + row[i + 2][1] + ' — ' + author + ' (CC0)</a>');
    return [credits, ...links].join(' · ') + end;
  });
}

function walk(directory) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) walk(path);
    else if (entry.name.endsWith('.html')) {
      const source = readFileSync(path, 'utf8');
      const output = render(source);
      if (source !== output) writeFileSync(path, output);
    }
  }
}
walk('dist');
