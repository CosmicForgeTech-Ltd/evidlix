const KEY = /^[A-Z][A-Z0-9_]{0,254}-[1-9]\d{0,18}$/;

/** Splits free text into unique, upper-case issue keys and reports the rest. */
export function parseIssueKeys(input: string): { keys: string[]; invalid: string[] } {
  const keys = new Set<string>();
  const invalid = new Set<string>();
  for (const token of input.split(/[\s,;]+/)) {
    if (!token) continue;
    const key = token.toUpperCase();
    if (KEY.test(key)) keys.add(key);
    else invalid.add(token);
  }
  return { keys: [...keys], invalid: [...invalid] };
}

/** Orders keys by project, then by number, so output is deterministic. */
export function compareKeys(a: string, b: string): number {
  const [projectA, numberA] = split(a);
  const [projectB, numberB] = split(b);
  if (projectA !== projectB) return projectA < projectB ? -1 : 1;
  return numberA - numberB;
}

function split(key: string): [string, number] {
  const dash = key.lastIndexOf('-');
  return [key.slice(0, dash), Number(key.slice(dash + 1))];
}
