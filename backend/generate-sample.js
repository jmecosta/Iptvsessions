'use strict';
// Generates sample.m3u: ~200 clearly fake channels (example.com URLs,
// {username}/{password} placeholders). Run: node generate-sample.js
const fs = require('node:fs');
const path = require('node:path');

const groups = {
  Finland: ['Yle TV1', 'Yle TV2', 'MTV3', 'Nelonen', 'Yle Teema', 'Sub', 'Jim', 'Liv', 'AVA', 'Hero'],
  Sports: ['Eurosport', 'Viaplay Sports', 'C More Sport', 'Premier Sports', 'Arena Sport', 'Golf Channel', 'Motorvision', 'Fight Network', 'Extreme Sports', 'Olympic Channel'],
  Movies: ['Film Channel', 'Cinema World', 'Action Movies', 'Comedy Central Films', 'Drama Channel', 'Sci-Fi Movies', 'Horror Channel', 'Classic Cinema', 'Family Movies', 'Thriller Channel'],
  News: ['World News', 'Euro News', 'Business News', 'Weather Channel', 'Documentary News', 'Politics Today', 'Science News', 'Travel News', 'Tech News', 'Local News'],
  Kids: ['Kids Channel', 'Cartoon World', 'Junior TV', 'Story Time', 'Animal Kids', 'Learning TV', 'Music Kids', 'Adventure Kids', 'Puppet Channel', 'Space Kids'],
};
const suffixes = ['', ' HD', ' 2', ' Plus'];

const lines = ['#EXTM3U'];
let n = 0;
for (const [group, bases] of Object.entries(groups)) {
  for (const base of bases) {
    for (const suffix of suffixes) {
      n++;
      const name = base + suffix;
      const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
      lines.push(`#EXTINF:-1 tvg-id="${slug}.fake" tvg-logo="https://example.com/logos/${slug}.png" group-title="${group}",${name}`);
      lines.push(`https://example.com/live/{username}/{password}/${slug}.m3u8`);
    }
  }
}
const out = path.join(__dirname, 'sample.m3u');
fs.writeFileSync(out, lines.join('\n') + '\n');
console.log(`Wrote ${n} fake channels to ${out}`);
