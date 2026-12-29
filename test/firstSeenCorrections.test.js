import { expect } from 'chai';

import { applyFirstSeenCorrections, loadFirstSeenCorrections } from '../src/firstSeenCorrections.js';

const ISO_UTC_DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/;

describe('loadFirstSeenCorrections', () => {
  it('should load corrections made of a published date and earlier dates to restore by store_slug', () => {
    const corrections = loadFirstSeenCorrections();
    expect(corrections).to.be.an('array');
    const slugs = corrections.flatMap(({ dates }) => Object.keys(dates));
    // A slug restored by two corrections would depend on their order.
    expect(new Set(slugs).size).to.equal(slugs.length);
    for (const { published, dates } of corrections) {
      expect(published).to.match(ISO_UTC_DATE);
      for (const [slug, date] of Object.entries(dates)) {
        // Keyed by store_slug ("owner/repo"), never by display name.
        expect(slug, slug).to.match(/^[^/\s]+\/[^/\s]+$/);
        expect(date, slug).to.match(ISO_UTC_DATE);
        // A first indexing date can only have been overwritten by a later one.
        expect(Date.parse(date), slug).to.be.lessThan(Date.parse(published));
      }
    }
  });
});

describe('applyFirstSeenCorrections', () => {
  const slug = 'john/gladys-open-meteo-demo';
  const RESET_AT = '2026-12-27T23:46:25.254Z';
  const corrections = [{ published: RESET_AT, dates: { [slug]: '2026-10-25T18:58:30.360Z' } }];

  it('should restore the date of a slug published with the date stamped by mistake', () => {
    expect(
      applyFirstSeenCorrections({ [slug]: RESET_AT, 'zoe/first-indexed-then': RESET_AT }, corrections),
    ).to.deep.equal({ [slug]: '2026-10-25T18:58:30.360Z', 'zoe/first-indexed-then': RESET_AT });
  });

  it('should change nothing once the date is restored', () => {
    const restored = applyFirstSeenCorrections({ [slug]: RESET_AT }, corrections);
    expect(applyFirstSeenCorrections(restored, corrections)).to.deep.equal(restored);
  });

  it('should keep any other published date, earlier or later', () => {
    for (const date of ['2026-09-01T00:00:00.000Z', '2026-12-29T08:00:00.000Z']) {
      expect(applyFirstSeenCorrections({ [slug]: date }, corrections)).to.deep.equal({ [slug]: date });
    }
  });

  it('should ignore a slug that has no published date', () => {
    expect(applyFirstSeenCorrections({}, corrections)).to.deep.equal({});
  });

  it('should apply every correction to its own published date', () => {
    const later = { published: '2026-12-28T06:09:09.239Z', dates: { 'zoe/other': '2026-11-02T00:00:00.000Z' } };
    expect(
      applyFirstSeenCorrections({ [slug]: RESET_AT, 'zoe/other': later.published }, [...corrections, later]),
    ).to.deep.equal({ [slug]: '2026-10-25T18:58:30.360Z', 'zoe/other': '2026-11-02T00:00:00.000Z' });
  });
});
