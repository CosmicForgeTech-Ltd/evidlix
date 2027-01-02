// Checks downloaded packages: npm run verify:package -- part1.zip [part2.zip …] [--manifest <sha256>]
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { unzipSync } from 'fflate';

const args = process.argv.slice(2);
const at = args.indexOf('--manifest');
const expected = at >= 0 ? args.splice(at, 2)[1]?.toLowerCase() : null;
if (args.length === 0 || (at >= 0 && !/^[a-f0-9]{64}$/.test(expected ?? ''))) {
  console.error(
    'Usage: npm run verify:package -- <package.zip> [more parts] [--manifest <sha256>]',
  );
  process.exit(2);
}

const sha = (data) => createHash('sha256').update(data).digest('hex');
const files = new Map();
const problems = [];
let folder;
for (const zip of args) {
  for (const [path, data] of Object.entries(unzipSync(readFileSync(zip)))) {
    const root = path.split('/')[0];
    folder ??= root;
    if (
      !root.startsWith('evidlix-') ||
      root !== folder ||
      !path.includes('/') ||
      path.includes('\\') ||
      path.split('/').some((part) => ['', '.', '..'].includes(part))
    )
      problems.push('Unexpected archive path');
    const inner = path.slice(path.indexOf('/') + 1);
    if (files.has(inner)) problems.push(`${inner}: appears more than once`);
    files.set(inner, data);
  }
}

const read = (path) => {
  if (!files.has(path)) {
    console.error(`${path} is missing. Supply every part of the package.`);
    process.exit(1);
  }
  return new TextDecoder().decode(files.get(path));
};
const sums = new Map(
  read('SHA256SUMS')
    .trim()
    .split('\n')
    .map((line) => [line.slice(66), line.slice(0, 64)]),
);
for (const [path, hash] of sums) {
  if (!files.has(path)) problems.push(`${path}: missing`);
  else if (sha(files.get(path)) !== hash) problems.push(`${path}: changed`);
}
for (const path of files.keys()) {
  if (path !== 'SHA256SUMS' && !sums.has(path)) problems.push(`${path}: not listed`);
}

const manifest = JSON.parse(read('manifest.json'));
// The sums file travels with the ZIP. Bind every payload to the independently
// supplied manifest checksum, including the complete set of expected paths.
const listed = new Set(['manifest.json', 'SHA256SUMS']);
if (manifest.parts !== args.length) problems.push('Wrong number of parts');
for (const { path, bytes, sha256 } of [
  ...manifest.documents,
  ...manifest.items.filter((item) => item.type === 'attachment' && item.status === 'COMPLETE'),
]) {
  if (listed.has(path)) problems.push(path + ': repeated in manifest');
  listed.add(path);
  if (files.get(path)?.length !== bytes || sums.get(path) !== sha256)
    problems.push(path + ': differs from manifest');
}
for (const path of files.keys())
  if (!listed.has(path)) problems.push(path + ': absent from manifest');
const actual = sha(files.get('manifest.json'));
if (expected && expected !== actual)
  problems.push('manifest.json: does not match the checksum given');

if (problems.length > 0) {
  console.error(`The package is not intact:\n- ${problems.join('\n- ')}`);
  process.exit(1);
}
console.log(`Intact: ${sums.size} files, export ${manifest.run.state}`);
console.log(`Manifest checksum: ${actual}${expected ? ' (matches)' : ''}`);
