// Prints one SHA-256 over every file of the built app, to show that two builds are the same.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = 'static/app/dist';
const files = readdirSync(root, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile())
  .map((entry) => join(entry.parentPath, entry.name))
  .sort();
if (files.length === 0) throw new Error(`${root} is empty`);
const total = createHash('sha256');
for (const file of files) {
  total.update(`${createHash('sha256').update(readFileSync(file)).digest('hex')}  ${file}\n`);
}
console.log(total.digest('hex'));
