import { expect } from 'chai';

import { applyFirstSeenCorrections, loadFirstSeenCorrections } from '../src/firstSeenCorrections.js';

describe('loadFirstSeenCorrections', () => {
  it('should load a mapping of store_slug to ISO 8601 UTC date', () => {
    const corrections = loadFirstSeenCorrections();
    expect(corrections).to.be.an('object');
    for (const [slug, date] of Object.entries(corrections)) {
      // Keyed by store_slug ("owner/repo"), never by display name.
      expect(slug, slug).to.match(/^[^/\s]+\/[^/\s]+$/);
      expect(date, slug).to.match(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/);
      expect(Date.parse(date), slug).to.be.a('number').that.is.not.NaN;
    }
  });
});

describe('applyFirstSeenCorrections', () => {
  const slug = 'john/gladys-open-meteo-demo';

  it('should replace a published date by an earlier correction', () => {
    expect(
      applyFirstSeenCorrections(
        { [slug]: '2026-12-27T23:46:25.254Z', 'zoe/untouched': '2026-11-01T00:00:00.000Z' },
        { [slug]: '2026-10-25T18:58:30.360Z' },
      ),
    ).to.deep.equal({ [slug]: '2026-10-25T18:58:30.360Z', 'zoe/untouched': '2026-11-01T00:00:00.000Z' });
  });

  it('should compare the dates whatever their precision', () => {
    // Same second: as strings, "…15Z" sorts after "…15.500Z".
    expect(
      applyFirstSeenCorrections({ [slug]: '2026-07-20T16:03:15.500Z' }, { [slug]: '2026-07-20T16:03:15Z' }),
    ).to.deep.equal({ [slug]: '2026-07-20T16:03:15Z' });
  });

  it('should keep a published date that is not later than the correction', () => {
    const published = { [slug]: '2026-10-25T18:58:30.360Z' };
    expect(applyFirstSeenCorrections(published, { [slug]: '2026-12-01T00:00:00.000Z' })).to.deep.equal(published);
    expect(applyFirstSeenCorrections(published, published)).to.deep.equal(published);
  });

  it('should ignore the correction of a slug that has no published date', () => {
    expect(applyFirstSeenCorrections({}, { [slug]: '2026-10-25T18:58:30.360Z' })).to.deep.equal({});
  });
});
