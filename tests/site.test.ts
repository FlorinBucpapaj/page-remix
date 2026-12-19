import { describe, expect, it } from 'vitest';
import { browserFamily, uninstallUrl, SITE_URL } from '@/core/site';

describe('uninstall survey url', () => {
  it('carries only the version and browser family', () => {
    expect(uninstallUrl('0.1.1', 'Edge')).toBe(`${SITE_URL}goodbye.html?v=0.1.1&b=Edge`);
  });

  it('strips anything unexpected', () => {
    const u = uninstallUrl('0.1.1 build<script>', 'Ed ge&x=1');
    expect(u).toBe(`${SITE_URL}goodbye.html?v=0.1.1buildscript&b=Edgex1`);
    expect(u.length).toBeLessThanOrEqual(1023);
  });

  it('names the browser family without its version', () => {
    expect(browserFamily([{ brand: 'Not)A;Brand' }, { brand: 'Microsoft Edge' }, { brand: 'Chromium' }])).toBe('Edge');
    expect(browserFamily([{ brand: 'Chromium' }, { brand: 'Google Chrome' }])).toBe('Chrome');
    expect(browserFamily([{ brand: 'Brave' }, { brand: 'Chromium' }])).toBe('Brave');
    expect(browserFamily(undefined, 'Mozilla/5.0 Chrome/140.0 Safari/537.36 Edg/140.0')).toBe('Edge');
    expect(browserFamily(undefined, '')).toBe('Other');
  });
});
