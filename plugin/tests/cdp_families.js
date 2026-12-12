// Prints the CDP8 program families Spindle's specs use (incl. pre-steps like pvoc, repitch, filtrage).
//   node plugin/tests/cdp_families.js prototype/spindle/engine/specs.js
global.window = global;
require(require('path').resolve(process.argv[2]));
const used = new Set(['pvoc']);
for (const s of Object.values(SpindleSpecs.specs)) {
  if (!s.internal || s.program === 'synth wave') used.add(s.program.split(' ')[0]);
  for (const l of s.pre || []) used.add(l.split(' ')[0]);
}
console.log([...used].sort().join('\n'));
