import { expect } from 'chai';

import {
  fetchPreviousFirstSeen,
  fetchPreviousIndex,
  loadFirstSeenRestore,
  restoreFirstSeen,
} from '../src/previousIndex.js';

const STORE_BASE_URL = 'https://gladysassistant.github.io/integration-store';

describe('fetchPreviousIndex', () => {
  it('should fetch and return the previously published index', async () => {
    const previousIndex = {
      index_format: 1,
      generated_at: '2026-07-13T07:00:00.000Z',
      integrations: [{ store_slug: 'john/demo', first_seen_at: '2026-07-01T00:00:00.000Z' }],
    };
    const calls = [];
    const fetchFn = async (url, options) => {
      calls.push({ url, options });
      return new Response(JSON.stringify(previousIndex));
    };
    const index = await fetchPreviousIndex({ storeBaseUrl: STORE_BASE_URL, fetchFn });
    expect(index).to.deep.equal(previousIndex);
    expect(calls).to.have.lengthOf(1);
    expect(calls[0].url).to.equal(`${STORE_BASE_URL}/index.json`);
    expect(calls[0].options.signal).to.be.an.instanceOf(AbortSignal);
  });

  it('should return null when no index is published yet (first crawl of a fresh store)', async () => {
    const fetchFn = async () => new Response('not found', { status: 404 });
    expect(await fetchPreviousIndex({ storeBaseUrl: STORE_BASE_URL, fetchFn })).to.equal(null);
  });

  it('should throw on any other HTTP failure: a transient error must not re-seed every first_seen_at', async () => {
    const fetchFn = async () => new Response('oops', { status: 503 });
    try {
      await fetchPreviousIndex({ storeBaseUrl: STORE_BASE_URL, fetchFn });
      expect.fail('should have thrown');
    } catch (e) {
      expect(e.message).to.equal('previous index download failed (HTTP 503): refusing to rebuild without it');
    }
  });

  it('should throw when the previous index is not valid JSON', async () => {
    const fetchFn = async () => new Response('<!DOCTYPE html>');
    try {
      await fetchPreviousIndex({ storeBaseUrl: STORE_BASE_URL, fetchFn });
      expect.fail('should have thrown');
    } catch (e) {
      expect(e.message).to.equal('previous index is not valid JSON: refusing to rebuild without it');
    }
  });

  it('should throw when the previous index has an unexpected shape', async () => {
    for (const body of ['null', '"index"', '{"integrations": {}}', '{}']) {
      const fetchFn = async () => new Response(body);
      try {
        await fetchPreviousIndex({ storeBaseUrl: STORE_BASE_URL, fetchFn });
        expect.fail('should have thrown');
      } catch (e) {
        expect(e.message).to.equal('previous index has an unexpected shape: refusing to rebuild without it');
      }
    }
  });
});

describe('fetchPreviousFirstSeen', () => {
  it('should fetch and return the previously published dates', async () => {
    const urls = [];
    const fetchFn = async (url) => {
      urls.push(url);
      return new Response('{"john/demo":"2026-07-01T00:00:00.000Z"}');
    };
    expect(await fetchPreviousFirstSeen({ storeBaseUrl: STORE_BASE_URL, fetchFn })).to.deep.equal({
      'john/demo': '2026-07-01T00:00:00.000Z',
    });
    expect(urls).to.deep.equal([`${STORE_BASE_URL}/first-seen.json`]);
  });

  it('should return no date when the file is not published yet', async () => {
    const fetchFn = async () => new Response('not found', { status: 404 });
    expect(await fetchPreviousFirstSeen({ storeBaseUrl: STORE_BASE_URL, fetchFn })).to.deep.equal({});
  });

  it('should throw on any other HTTP failure', async () => {
    const fetchFn = async () => new Response('oops', { status: 503 });
    try {
      await fetchPreviousFirstSeen({ storeBaseUrl: STORE_BASE_URL, fetchFn });
      expect.fail('should have thrown');
    } catch (e) {
      expect(e.message).to.equal(
        'previous first-seen dates download failed (HTTP 503): refusing to rebuild without it',
      );
    }
  });

  it('should throw when the file has an unexpected shape', async () => {
    for (const body of ['null', '[]', '{"john/demo": 12}']) {
      const fetchFn = async () => new Response(body);
      try {
        await fetchPreviousFirstSeen({ storeBaseUrl: STORE_BASE_URL, fetchFn });
        expect.fail('should have thrown');
      } catch (e) {
        expect(e.message).to.equal('previous first-seen dates has an unexpected shape: refusing to rebuild without it');
      }
    }
  });
});

describe('restoreFirstSeen', () => {
  it('should put an overwritten date back, whatever its precision', () => {
    const published = { 'john/demo': '2026-12-27T23:46:25.254Z', 'john/old': '2026-12-27T23:46:25.254Z' };
    const restored = { 'john/demo': '2026-10-01T00:00:00.000Z', 'john/old': '2026-07-20T16:03:15Z' };
    expect(restoreFirstSeen(published, restored)).to.deep.equal(restored);
  });

  it('should never move a date later', () => {
    const published = { 'john/demo': '2026-09-01T00:00:00.000Z' };
    expect(restoreFirstSeen(published, { 'john/demo': '2026-10-01T00:00:00.000Z' })).to.deep.equal(published);
  });

  it('should leave alone a slug missing on either side', () => {
    const published = { 'john/new': '2026-12-28T00:00:00.000Z' };
    expect(restoreFirstSeen(published, { 'mallory/blocked': '2026-10-01T00:00:00.000Z' })).to.deep.equal(published);
  });
});

describe('loadFirstSeenRestore', () => {
  it('should hold valid dates, all prior to the incident', () => {
    const dates = Object.entries(loadFirstSeenRestore());
    expect(dates).to.not.have.lengthOf(0);
    for (const [storeSlug, date] of dates) {
      expect(storeSlug).to.match(/^[^/]+\/[^/]+$/);
      expect(Date.parse(date)).to.be.below(Date.parse('2026-12-27T07:06:00.000Z'));
    }
  });
});
