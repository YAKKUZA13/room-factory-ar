import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { defineConfig } from 'vitest/config';

const output = process.env.RF19_OUTPUT ? resolve(process.env.RF19_OUTPUT) : mkdtempSync(join(tmpdir(), 'rf19-results-'));
console.log('Журналы и сводки RF-19', output);

export default defineConfig({
  test: { include: ['tests/long/*.scenario.ts'], env: { RF19_OUTPUT: output }, testTimeout: 1_800_000, maxWorkers: 3 },
});
