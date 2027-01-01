// Validates manifest.yml offline against Atlassian's published schema and pins
// the app's security posture, so a wider scope or egress cannot slip in.
import { readFileSync } from 'node:fs';
import Ajv from 'ajv';
import { parse } from 'yaml';

const source = readFileSync('manifest.yml', 'utf8').replace(
  '${EVIDLIX_APP_ID}',
  '00000000-0000-4000-8000-000000000000',
);
const manifest = parse(source);
const schema = JSON.parse(
  readFileSync('node_modules/@forge/manifest/out/schema/manifest-schema.json', 'utf8'),
);
const validate = new Ajv({ strict: false, allErrors: true, logger: false }).compile(schema);
const problems = validate(manifest)
  ? []
  : validate.errors.map((error) => `${error.instancePath || '/'} ${error.message}`);

const scopes = [...manifest.permissions.scopes].sort().join(',');
if (scopes !== 'read:jira-work,storage:app') problems.push(`unexpected scopes: ${scopes}`);
if (manifest.permissions.external) problems.push('external egress is not allowed');
if (manifest.permissions.content) problems.push('the default content policy must not be relaxed');
if (manifest.remotes || manifest.modules.webtrigger) problems.push('remote access is not allowed');
if (manifest.app.licensing?.enabled !== true) problems.push('licensing must stay enabled');

if (problems.length > 0) {
  console.error(`manifest.yml is not valid:\n- ${problems.join('\n- ')}`);
  process.exit(1);
}
console.log('manifest.yml is valid');
