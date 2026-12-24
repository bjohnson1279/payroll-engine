import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

describe('Module entry point', () => {
  it('loads no server, database driver or schema library', () => {
    // Every package the entry point imports, directly or not.
    const script = `
      import { registerHooks } from 'node:module';
      const packages = new Set();
      registerHooks({
        resolve(specifier, context, next) {
          if (/^[@a-z]/.test(specifier) && !/^(node|file|data):/.test(specifier)) packages.add(specifier);
          return next(specifier, context);
        },
      });
      await import(${JSON.stringify(new URL('../../src/index.ts', import.meta.url).href)});
      console.log(JSON.stringify([...packages].sort()));`;
    const out = execFileSync(
      process.execPath,
      ['--import', 'tsx', '--input-type=module', '--eval', script],
      { encoding: 'utf8' },
    );
    expect(JSON.parse(out)).toEqual(['decimal.js', 'luxon']);
  });
});
