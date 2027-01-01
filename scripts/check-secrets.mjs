// Looks for credentials and customer data in every tracked or new file.
import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';

const PATTERNS = {
  'Atlassian API token': /\bATATT3[\w=-]{20,}/,
  'Atlassian OAuth or app secret': /\bATOA[\w-]{20,}|\bATCTT3[\w=-]{20,}/,
  'AWS access key': /\b(AKIA|ASIA)[A-Z0-9]{16}\b/,
  'GitHub token': /\b(gh[pousr]_[A-Za-z0-9]{30,}|github_pat_\w{30,})/,
  'Google API key': /\bAIza[\w-]{35}/,
  'Slack token': /\bxox[abprs]-[\w-]{10,}/,
  'Private key': /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  'JSON web token': /\beyJ[\w-]{10,}\.eyJ[\w-]{10,}\./,
  'Assigned secret':
    /(secret|token|password|api_?key)["']?\s*[:=]\s*["'][A-Za-z0-9+/_=-]{20,}["']/i,
  'Registered Forge app ID': /ari:cloud:ecosystem::app\/[0-9a-f]{8}-/,
  // Synthetic data uses only reserved domains.
  'Real site or email address':
    /\b(?!example\b|your-)[a-z0-9-]+\.atlassian\.net\b|[\w.+-]+@(?!example\.(com|invalid)|[\w.-]*\.invalid)(?:gmail|outlook|hotmail|yahoo)\.com/i,
};

const files = execFileSync('git', ['ls-files', '-co', '--exclude-standard', '-z'], {
  encoding: 'utf8',
})
  .split('\0')
  .filter((file) => file && file !== 'package-lock.json' && file !== 'scripts/check-secrets.mjs');

const found = [];
for (const file of files) {
  let text;
  try {
    if (statSync(file).size > 5_000_000) found.push(`${file}: file is too large to review`);
    text = readFileSync(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') continue;
    throw error;
  }
  text.split('\n').forEach((line, index) => {
    for (const [name, pattern] of Object.entries(PATTERNS)) {
      // The value itself is never printed.
      if (pattern.test(line)) found.push(`${file}:${index + 1}: ${name}`);
    }
  });
}
if (found.length > 0) {
  console.error(`Possible secrets or personal data:\n- ${found.join('\n- ')}`);
  process.exit(1);
}
console.log(`No secrets found in ${files.length} files`);
