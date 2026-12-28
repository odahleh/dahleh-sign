import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { serverDicts } from '../shared/i18n';
import en from '../src/locales/en';
import he from '../src/locales/he';
import ar from '../src/locales/ar';

const ui: Record<string, Record<string, string>> = { en, he, ar };
const all = (l: string) => ({ ...(serverDicts as Record<string, Record<string, string>>)[l], ...ui[l] });
const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');

function sources(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === 'locales' ? [] : sources(p);
    return /\.tsx?$/.test(e.name) ? [p] : [];
  });
}

test('every language has the same keys and placeholders', () => {
  for (const dicts of [ui, serverDicts as Record<string, Record<string, string>>]) {
    const keys = Object.keys(dicts.en).sort();
    for (const l of ['he', 'ar']) {
      assert.deepEqual(Object.keys(dicts[l]).sort(), keys, `${l} keys`);
      for (const k of keys) {
        assert.ok(dicts[l][k].trim(), `${l} ${k} is empty`);
        assert.equal(placeholders(dicts[l][k]), placeholders(dicts.en[k]), `${l} ${k} placeholders`);
      }
    }
  }
});

test('every key used by the interface exists', () => {
  const dict = all('en');
  const missing: string[] = [];
  const prefixes = new Set<string>();
  for (const file of sources('src')) {
    const code = fs.readFileSync(file, 'utf8');
    for (const m of code.matchAll(/\bt\(\s*'([^']+)'/g)) if (!(m[1] in dict)) missing.push(`${file}: ${m[1]}`);
    for (const m of code.matchAll(/\bt\(\s*`([^`$]+)\$\{/g)) prefixes.add(m[1]);
    for (const m of code.matchAll(/'((?:err|status|field|send|settings|sign|share|sub|docs|tpl|builder|verify|start|sig|auth|nav|common)\.[a-z0-9_.]+)'/g)) {
      if (!(m[1] in dict) && !m[1].endsWith('.')) missing.push(`${file}: ${m[1]} (literal)`);
    }
  }
  for (const p of prefixes) assert.ok(Object.keys(dict).some((k) => k.startsWith(p)), `no keys start with ${p}`);
  assert.deepEqual(missing, []);
});
