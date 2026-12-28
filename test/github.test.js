import { expect } from 'chai';

import { downloadCover, fetchDocFile, fetchManifestFile, searchRepositoriesByTopic } from '../src/github.js';

/**
 * Build a GitHub search API repository item.
 * @param {string} owner - Owner login.
 * @param {string} repo - Repository name.
 * @returns {object} Search API item.
 */
function searchItem(owner, repo) {
  return {
    full_name: `${owner}/${repo}`,
    name: repo,
    html_url: `https://github.com/${owner}/${repo}`,
    default_branch: 'main',
    stargazers_count: 12,
    created_at: '2026-01-05T09:00:00Z',
    pushed_at: '2026-07-10T12:00:00Z',
    owner: { login: owner, avatar_url: `https://avatars.githubusercontent.com/${owner}` },
  };
}

const silentLogger = { warn: () => {} };

const noSleep = async () => {};

describe('searchRepositoriesByTopic', () => {
  it('should query the topic and map repository metadata', async () => {
    const calls = [];
    const fetchFn = async (url, options) => {
      calls.push({ url, options });
      return new Response(JSON.stringify({ total_count: 1, items: [searchItem('john', 'demo')] }));
    };
    const repositories = await searchRepositoriesByTopic({
      topic: 'gladys-assistant-integration',
      token: 'gh-token',
      fetchFn,
    });
    expect(repositories).to.deep.equal([
      {
        storeSlug: 'john/demo',
        owner: 'john',
        repo: 'demo',
        repoUrl: 'https://github.com/john/demo',
        defaultBranch: 'main',
        stars: 12,
        createdAt: '2026-01-05T09:00:00Z',
        pushedAt: '2026-07-10T12:00:00Z',
        ownerAvatarUrl: 'https://avatars.githubusercontent.com/john',
      },
    ]);
    expect(calls).to.have.lengthOf(1);
    expect(calls[0].url).to.include(encodeURIComponent('topic:gladys-assistant-integration is:public'));
    expect(calls[0].url).to.include('&sort=updated&order=desc&per_page=100&page=1');
    expect(calls[0].options.headers.Authorization).to.equal('Bearer gh-token');
    expect(calls[0].options.signal).to.be.instanceOf(AbortSignal);
  });

  it('should not send an Authorization header without a token', async () => {
    let headers;
    const fetchFn = async (_url, options) => {
      headers = options.headers;
      return new Response(JSON.stringify({ total_count: 0, items: [] }));
    };
    await searchRepositoriesByTopic({ topic: 'x', fetchFn });
    expect(headers).to.not.have.property('Authorization');
  });

  it('should paginate until a page is not full', async () => {
    const pages = [
      { total_count: 3, items: [searchItem('a', 'r1'), searchItem('b', 'r2')] },
      { total_count: 3, items: [searchItem('c', 'r3')] },
    ];
    const requestedPages = [];
    const fetchFn = async (url) => {
      requestedPages.push(new URL(url).searchParams.get('page'));
      return new Response(JSON.stringify(pages.shift()));
    };
    const repositories = await searchRepositoriesByTopic({ topic: 'x', fetchFn, perPage: 2 });
    expect(repositories.map((r) => r.storeSlug)).to.deep.equal(['a/r1', 'b/r2', 'c/r3']);
    expect(requestedPages).to.deep.equal(['1', '2']);
  });

  it('should search the whole creation-date range, from 2007 to now rounded up to the second', async () => {
    const queries = [];
    const fetchFn = async (url) => {
      queries.push(new URL(url).searchParams.get('q'));
      return new Response(JSON.stringify({ total_count: 0, items: [] }));
    };
    await searchRepositoriesByTopic({ topic: 'x', fetchFn, nowFn: () => Date.UTC(2026, 0, 5, 9, 0, 0, 1) });
    expect(queries).to.deep.equal(['topic:x is:public created:2007-01-01T00:00:00Z..2026-01-05T09:00:01Z']);
  });

  it('should split a slice over the search API cap by creation date and collect every repository', async () => {
    // 5 repositories, cap 2, page size 2: the whole range is over the cap,
    // so is its second half; the leaves each fit in the cap.
    const created = {
      'a/r1': Date.UTC(2010, 0, 1),
      'b/r2': Date.UTC(2020, 0, 1),
      'c/r3': Date.UTC(2024, 0, 1),
      'd/r4': Date.UTC(2025, 6, 1),
      'e/r5': Date.UTC(2026, 0, 1),
    };
    const queries = [];
    const fetchFn = async (url) => {
      const params = new URL(url).searchParams;
      const query = params.get('q');
      const page = Number(params.get('page'));
      const perPage = Number(params.get('per_page'));
      queries.push(`${query} page=${page}`);
      const [, from, to] = query.match(/created:(\S+)\.\.(\S+)$/);
      const matching = Object.entries(created)
        .filter(([, createdAt]) => createdAt >= Date.parse(from) && createdAt <= Date.parse(to))
        .map(([slug]) => searchItem(...slug.split('/')));
      return new Response(
        JSON.stringify({ total_count: matching.length, items: matching.slice((page - 1) * perPage, page * perPage) }),
      );
    };
    const warnings = [];
    const repositories = await searchRepositoriesByTopic({
      topic: 'x',
      fetchFn,
      perPage: 2,
      maxResults: 2,
      logger: { warn: (message) => warnings.push(message) },
      nowFn: () => Date.UTC(2026, 6, 1),
    });
    expect(repositories.map((r) => r.storeSlug).sort()).to.deep.equal(['a/r1', 'b/r2', 'c/r3', 'd/r4', 'e/r5']);
    expect(warnings).to.deep.equal([]);
    // every probe splits at a second boundary, the slices never overlap, and
    // a slice is left as soon as its total_count is collected (no extra page)
    expect(queries).to.deep.equal([
      'topic:x is:public created:2007-01-01T00:00:00Z..2026-07-01T00:00:00Z page=1',
      'topic:x is:public created:2007-01-01T00:00:00Z..2016-09-30T12:00:00Z page=1',
      'topic:x is:public created:2016-09-30T12:00:01Z..2026-07-01T00:00:00Z page=1',
      'topic:x is:public created:2016-09-30T12:00:01Z..2021-08-15T18:00:00Z page=1',
      'topic:x is:public created:2021-08-15T18:00:01Z..2026-07-01T00:00:00Z page=1',
      'topic:x is:public created:2021-08-15T18:00:01Z..2024-01-22T21:00:00Z page=1',
      'topic:x is:public created:2024-01-22T21:00:01Z..2026-07-01T00:00:00Z page=1',
    ]);
  });

  it('should split a two-second slice over the cap into two single-second slices', async () => {
    const queries = [];
    const fetchFn = async (url) => {
      const query = new URL(url).searchParams.get('q');
      queries.push(query);
      const twoSeconds = query.endsWith('2007-01-01T00:00:00Z..2007-01-01T00:00:01Z');
      return new Response(JSON.stringify({ total_count: twoSeconds ? 3 : 1, items: [searchItem('a', 'r1')] }));
    };
    const warnings = [];
    await searchRepositoriesByTopic({
      topic: 'x',
      fetchFn,
      perPage: 2,
      maxResults: 2,
      logger: { warn: (message) => warnings.push(message) },
      nowFn: () => Date.UTC(2007, 0, 1, 0, 0, 1),
    });
    expect(queries).to.deep.equal([
      'topic:x is:public created:2007-01-01T00:00:00Z..2007-01-01T00:00:01Z',
      'topic:x is:public created:2007-01-01T00:00:00Z..2007-01-01T00:00:00Z',
      'topic:x is:public created:2007-01-01T00:00:01Z..2007-01-01T00:00:01Z',
    ]);
    expect(warnings).to.deep.equal([]);
  });

  it('should paginate a slice again when a page drifted, keeping a single entry per repository', async () => {
    // b/r2 is updated between the two page requests of the first pass: it
    // moves to the front, c/r3 is pushed to page 3 and the pass misses it.
    const pages = [
      { total_count: 3, items: [searchItem('a', 'r1'), searchItem('b', 'r2')] },
      { total_count: 3, items: [searchItem('b', 'r2')] },
      { total_count: 3, items: [searchItem('b', 'r2'), searchItem('a', 'r1')] },
      { total_count: 3, items: [searchItem('c', 'r3')] },
    ];
    const warnings = [];
    const fetchFn = async () => new Response(JSON.stringify(pages.shift()));
    const repositories = await searchRepositoriesByTopic({
      topic: 'x',
      fetchFn,
      perPage: 2,
      logger: { warn: (message) => warnings.push(message) },
    });
    expect(repositories.map((r) => r.storeSlug)).to.deep.equal(['a/r1', 'b/r2', 'c/r3']);
    expect(pages).to.deep.equal([]);
    expect(warnings).to.have.lengthOf(1);
    expect(warnings[0]).to.include('drifted while paginated (2/3 collected), crawling it again (pass 1/3)');
  });

  it('should give up on a slice that keeps drifting, with a warning', async () => {
    const warnings = [];
    let requests = 0;
    const fetchFn = async (url) => {
      requests += 1;
      const page = new URL(url).searchParams.get('page');
      const items = page === '1' ? [searchItem('a', 'r1'), searchItem('b', 'r2')] : [searchItem('b', 'r2')];
      return new Response(JSON.stringify({ total_count: 3, items }));
    };
    const repositories = await searchRepositoriesByTopic({
      topic: 'x',
      fetchFn,
      perPage: 2,
      logger: { warn: (message) => warnings.push(message) },
    });
    expect(repositories.map((r) => r.storeSlug)).to.deep.equal(['a/r1', 'b/r2']);
    expect(requests).to.equal(6);
    expect(warnings).to.have.lengthOf(3);
    expect(warnings[2]).to.include('still incomplete after 3 passes (2/3 collected)');
  });

  it('should retry a page flagged incomplete after a delay, then accept it', async () => {
    const sleeps = [];
    const warnings = [];
    const responses = [
      new Response(JSON.stringify({ total_count: 0, incomplete_results: true, items: [] })),
      new Response(JSON.stringify({ total_count: 1, incomplete_results: false, items: [searchItem('a', 'r1')] })),
    ];
    const repositories = await searchRepositoriesByTopic({
      topic: 'x',
      fetchFn: async () => responses.shift(),
      logger: { warn: (message) => warnings.push(message) },
      sleepFn: (ms) => sleeps.push(ms),
    });
    expect(repositories.map((r) => r.storeSlug)).to.deep.equal(['a/r1']);
    expect(sleeps).to.deep.equal([10000]);
    expect(warnings).to.have.lengthOf(1);
    expect(warnings[0]).to.include('incomplete results');
  });

  it('should use a page still flagged incomplete once the retries are exhausted', async () => {
    const sleeps = [];
    const fetchFn = async () =>
      new Response(JSON.stringify({ total_count: 1, incomplete_results: true, items: [searchItem('a', 'r1')] }));
    const repositories = await searchRepositoriesByTopic({
      topic: 'x',
      fetchFn,
      logger: silentLogger,
      sleepFn: (ms) => sleeps.push(ms),
    });
    expect(repositories.map((r) => r.storeSlug)).to.deep.equal(['a/r1']);
    expect(sleeps).to.deep.equal([10000, 10000]);
  });

  it('should stop and warn when the search API cap is reached on a slice too narrow to split', async () => {
    const warnings = [];
    const queries = [];
    const fetchFn = async (url) => {
      queries.push(new URL(url).searchParams.get('q'));
      return new Response(JSON.stringify({ total_count: 3, items: [searchItem('a', 'r1'), searchItem('b', 'r2')] }));
    };
    const repositories = await searchRepositoriesByTopic({
      topic: 'x',
      fetchFn,
      perPage: 2,
      maxResults: 2,
      logger: { warn: (message) => warnings.push(message) },
      // the floor of the range itself: a single-second slice
      nowFn: () => Date.UTC(2007, 0, 1),
    });
    expect(repositories).to.have.lengthOf(2);
    expect(queries).to.deep.equal(['topic:x is:public created:2007-01-01T00:00:00Z..2007-01-01T00:00:00Z']);
    expect(warnings).to.have.lengthOf(1);
    expect(warnings[0]).to.include('cap reached');
    expect(warnings[0]).to.include('2007-01-01T00:00:00Z..2007-01-01T00:00:00Z');
  });

  it('should throw when the search request fails', async () => {
    const fetchFn = async () => new Response('server error', { status: 500 });
    try {
      await searchRepositoriesByTopic({ topic: 'x', fetchFn, logger: silentLogger });
      expect.fail('should have thrown');
    } catch (e) {
      expect(e.message).to.equal('GitHub repository search failed (HTTP 500)');
    }
  });

  it('should throw immediately on a 403 without rate-limit headers, without sleeping', async () => {
    const sleeps = [];
    const fetchFn = async () => new Response('forbidden', { status: 403 });
    try {
      await searchRepositoriesByTopic({ topic: 'x', fetchFn, logger: silentLogger, sleepFn: (ms) => sleeps.push(ms) });
      expect.fail('should have thrown');
    } catch (e) {
      expect(e.message).to.equal('GitHub repository search failed (HTTP 403)');
    }
    expect(sleeps).to.deep.equal([]);
  });

  it('should retry a rate-limited 403 honoring Retry-After, then succeed', async () => {
    const sleeps = [];
    const responses = [
      new Response('rate limited', { status: 403, headers: { 'retry-after': '7', 'x-ratelimit-remaining': '0' } }),
      new Response(JSON.stringify({ total_count: 1, items: [searchItem('john', 'demo')] })),
    ];
    const repositories = await searchRepositoriesByTopic({
      topic: 'x',
      fetchFn: async () => responses.shift(),
      logger: silentLogger,
      sleepFn: (ms) => sleeps.push(ms),
    });
    expect(repositories.map((r) => r.storeSlug)).to.deep.equal(['john/demo']);
    expect(sleeps).to.deep.equal([7000]);
  });

  it('should cap the Retry-After delay at 60 seconds', async () => {
    const sleeps = [];
    const responses = [
      new Response('rate limited', { status: 429, headers: { 'retry-after': '3600' } }),
      new Response(JSON.stringify({ total_count: 0, items: [] })),
    ];
    await searchRepositoriesByTopic({
      topic: 'x',
      fetchFn: async () => responses.shift(),
      logger: silentLogger,
      sleepFn: (ms) => sleeps.push(ms),
    });
    expect(sleeps).to.deep.equal([60000]);
  });

  it('should derive the delay from x-ratelimit-reset when Retry-After is absent', async () => {
    const sleeps = [];
    const responses = [
      new Response('rate limited', {
        status: 403,
        headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1030' },
      }),
      new Response(JSON.stringify({ total_count: 0, items: [] })),
    ];
    await searchRepositoriesByTopic({
      topic: 'x',
      fetchFn: async () => responses.shift(),
      logger: silentLogger,
      sleepFn: (ms) => sleeps.push(ms),
      nowFn: () => 1000 * 1000,
    });
    expect(sleeps).to.deep.equal([30000]);
  });

  it('should fall back to a default delay when the reset time is in the past', async () => {
    const sleeps = [];
    const responses = [
      new Response('rate limited', {
        status: 403,
        headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '900' },
      }),
      new Response(JSON.stringify({ total_count: 0, items: [] })),
    ];
    await searchRepositoriesByTopic({
      topic: 'x',
      fetchFn: async () => responses.shift(),
      logger: silentLogger,
      sleepFn: (ms) => sleeps.push(ms),
      nowFn: () => 1000 * 1000,
    });
    expect(sleeps).to.deep.equal([10000]);
  });

  it('should retry with the default sleep and clock when none are injected', async () => {
    const responses = [
      new Response('rate limited', { status: 429, headers: { 'retry-after': '0.001' } }),
      new Response(JSON.stringify({ total_count: 0, items: [] })),
    ];
    const repositories = await searchRepositoriesByTopic({
      topic: 'x',
      fetchFn: async () => responses.shift(),
      logger: silentLogger,
    });
    expect(repositories).to.deep.equal([]);
  });

  it('should fail clearly once rate-limit retries are exhausted', async () => {
    const sleeps = [];
    const warnings = [];
    const fetchFn = async () => new Response('rate limited', { status: 429, headers: { 'retry-after': '1' } });
    try {
      await searchRepositoriesByTopic({
        topic: 'x',
        fetchFn,
        logger: { warn: (message) => warnings.push(message) },
        sleepFn: (ms) => sleeps.push(ms),
      });
      expect.fail('should have thrown');
    } catch (e) {
      expect(e.message).to.equal('GitHub repository search failed (HTTP 429)');
    }
    expect(sleeps).to.deep.equal([1000, 1000]);
    expect(warnings).to.have.lengthOf(2);
    expect(warnings[0]).to.include('rate limited');
  });
});

describe('fetchManifestFile', () => {
  const params = { owner: 'john', repo: 'demo', defaultBranch: 'main' };

  it('should fetch the raw manifest on the default branch', async () => {
    let requestedUrl;
    let requestOptions;
    const fetchFn = async (url, options) => {
      requestedUrl = url;
      requestOptions = options;
      return new Response('{"manifest_version":1}');
    };
    const result = await fetchManifestFile({ ...params, fetchFn, sleepFn: noSleep });
    expect(result).to.deep.equal({ status: 'ok', raw: '{"manifest_version":1}' });
    expect(requestedUrl).to.equal('https://raw.githubusercontent.com/john/demo/main/gladys-assistant-integration.json');
    expect(requestOptions.signal).to.be.instanceOf(AbortSignal);
  });

  it('should handle an empty response body', async () => {
    const fetchFn = async () => new Response(null, { status: 200 });
    expect(await fetchManifestFile({ ...params, fetchFn, sleepFn: noSleep })).to.deep.equal({ status: 'ok', raw: '' });
  });

  it('should report network failures as unavailable', async () => {
    const fetchFn = async () => {
      throw new Error('getaddrinfo ENOTFOUND raw.githubusercontent.com');
    };
    expect(await fetchManifestFile({ ...params, fetchFn, sleepFn: noSleep })).to.deep.equal({
      status: 'unavailable',
      reason: 'download failed (getaddrinfo ENOTFOUND raw.githubusercontent.com)',
    });
  });

  it('should report a missing manifest as not_found', async () => {
    const fetchFn = async () => new Response('Not Found', { status: 404 });
    expect(await fetchManifestFile({ ...params, fetchFn, sleepFn: noSleep })).to.deep.equal({ status: 'not_found' });
  });

  it('should report server failures as unavailable', async () => {
    const fetchFn = async () => new Response('oops', { status: 500 });
    expect(await fetchManifestFile({ ...params, fetchFn, sleepFn: noSleep })).to.deep.equal({
      status: 'unavailable',
      reason: 'download failed (HTTP 500)',
    });
  });

  it('should reject a file too large to be a manifest', async () => {
    const fetchFn = async () => new Response('x'.repeat(101 * 1024));
    expect(await fetchManifestFile({ ...params, fetchFn, sleepFn: noSleep })).to.deep.equal({
      status: 'error',
      reason: 'file too large (> 100 KB)',
    });
  });
});

describe('fetchDocFile', () => {
  const params = { owner: 'john', repo: 'demo', defaultBranch: 'main', lang: 'en' };

  it('should fetch the raw documentation file on the default branch', async () => {
    let requestedUrl;
    let requestOptions;
    const fetchFn = async (url, options) => {
      requestedUrl = url;
      requestOptions = options;
      return new Response('# My integration');
    };
    const result = await fetchDocFile({ ...params, fetchFn, sleepFn: noSleep });
    expect(result).to.deep.equal({ status: 'ok', raw: '# My integration' });
    expect(requestedUrl).to.equal('https://raw.githubusercontent.com/john/demo/main/docs/en.md');
    expect(requestOptions.signal).to.be.instanceOf(AbortSignal);
  });

  it('should report a missing documentation file as not_found', async () => {
    const fetchFn = async () => new Response('Not Found', { status: 404 });
    expect(await fetchDocFile({ ...params, fetchFn, sleepFn: noSleep })).to.deep.equal({ status: 'not_found' });
  });

  it('should report server failures as unavailable', async () => {
    const fetchFn = async () => new Response('oops', { status: 500 });
    expect(await fetchDocFile({ ...params, fetchFn, sleepFn: noSleep })).to.deep.equal({
      status: 'unavailable',
      reason: 'download failed (HTTP 500)',
    });
  });

  it('should report network failures as unavailable', async () => {
    const fetchFn = async () => {
      throw new Error('getaddrinfo ENOTFOUND raw.githubusercontent.com');
    };
    expect(await fetchDocFile({ ...params, fetchFn, sleepFn: noSleep })).to.deep.equal({
      status: 'unavailable',
      reason: 'download failed (getaddrinfo ENOTFOUND raw.githubusercontent.com)',
    });
  });

  it('should reject a file too large to be a documentation page', async () => {
    const fetchFn = async () => new Response('x'.repeat(201 * 1024));
    expect(await fetchDocFile({ ...params, fetchFn, sleepFn: noSleep })).to.deep.equal({
      status: 'error',
      reason: 'file too large (> 200 KB)',
    });
  });
});

describe('downloadCover', () => {
  it('should download the cover bytes without following redirects', async () => {
    const data = Buffer.from('fake-image-bytes');
    let requestOptions;
    const fetchFn = async (_url, options) => {
      requestOptions = options;
      return new Response(data);
    };
    const result = await downloadCover({ url: 'https://example.com/cover.jpg', fetchFn, sleepFn: noSleep });
    expect(result.status).to.equal('ok');
    expect(result.data.equals(data)).to.equal(true);
    expect(requestOptions.redirect).to.equal('manual');
    expect(requestOptions.signal).to.be.instanceOf(AbortSignal);
  });

  it('should reject an invalid URL', async () => {
    expect(await downloadCover({ url: 'not a url', fetchFn: async () => new Response('x') })).to.deep.equal({
      status: 'error',
      reason: 'invalid URL',
    });
  });

  it('should reject a non-https URL', async () => {
    expect(
      await downloadCover({ url: 'http://example.com/cover.jpg', fetchFn: async () => new Response('x') }),
    ).to.deep.equal({ status: 'error', reason: 'only https URLs are allowed' });
  });

  it('should reject a private or reserved host without fetching', async () => {
    let fetched = false;
    const fetchFn = async () => {
      fetched = true;
      return new Response('x');
    };
    expect(await downloadCover({ url: 'https://192.168.1.10/cover.jpg', fetchFn })).to.deep.equal({
      status: 'error',
      reason: 'forbidden host (private or reserved address)',
    });
    expect(await downloadCover({ url: 'https://[::1]/cover.jpg', fetchFn })).to.deep.equal({
      status: 'error',
      reason: 'forbidden host (private or reserved address)',
    });
    expect(fetched).to.equal(false);
  });

  it('should reject a redirect instead of following it', async () => {
    const fetchFn = async () => new Response('moved', { status: 301 });
    expect(await downloadCover({ url: 'https://example.com/cover.jpg', fetchFn, sleepFn: noSleep })).to.deep.equal({
      status: 'error',
      reason: 'redirect not followed (HTTP 301) — serve the cover from a direct URL',
    });
  });

  it('should handle an empty response body', async () => {
    const fetchFn = async () => new Response(null, { status: 200 });
    const result = await downloadCover({ url: 'https://example.com/cover.jpg', fetchFn, sleepFn: noSleep });
    expect(result.status).to.equal('ok');
    expect(result.data.length).to.equal(0);
  });

  it('should report HTTP failures', async () => {
    const fetchFn = async () => new Response('Not Found', { status: 404 });
    expect(await downloadCover({ url: 'https://example.com/cover.jpg', fetchFn, sleepFn: noSleep })).to.deep.equal({
      status: 'error',
      reason: 'download failed (HTTP 404)',
    });
  });

  it('should report network failures', async () => {
    const fetchFn = async () => {
      throw new Error('getaddrinfo ENOTFOUND example.com');
    };
    expect(await downloadCover({ url: 'https://example.com/cover.jpg', fetchFn, sleepFn: noSleep })).to.deep.equal({
      status: 'unavailable',
      reason: 'download failed (getaddrinfo ENOTFOUND example.com)',
    });
  });

  it('should stop reading past the download cap', async () => {
    const fetchFn = async () => new Response(Buffer.alloc(2 * 1024 * 1024));
    expect(await downloadCover({ url: 'https://example.com/huge.jpg', fetchFn })).to.deep.equal({
      status: 'error',
      reason: 'expected ≤ 150 KB, got more than 1024 KB',
    });
  });
});

describe('download retries', () => {
  const params = { owner: 'john', repo: 'demo', defaultBranch: 'main', lang: 'en' };
  const downloads = {
    fetchManifestFile: (options) => fetchManifestFile({ ...params, ...options }),
    fetchDocFile: (options) => fetchDocFile({ ...params, ...options }),
    downloadCover: (options) => downloadCover({ url: 'https://example.com/cover.jpg', ...options }),
  };

  /**
   * Run a download against a scripted list of answers (a Response, or an
   * Error to throw), recording the delays waited between the attempts.
   * @param {Function} download - One of the downloads above.
   * @param {(Response|Error)[]} answers - Successive answers of the host.
   * @returns {Promise<{result: object, sleeps: number[], unused: number}>} Outcome.
   */
  async function run(download, answers) {
    const sleeps = [];
    const queue = [...answers];
    const fetchFn = async () => {
      const answer = queue.shift();
      if (answer instanceof Error) {
        throw answer;
      }
      return answer;
    };
    const result = await download({ fetchFn, sleepFn: async (ms) => sleeps.push(ms) });
    return { result, sleeps, unused: queue.length };
  }

  for (const [name, download] of Object.entries(downloads)) {
    describe(name, () => {
      it('should retry a 5xx then a network error, and succeed', async () => {
        const { result, sleeps } = await run(download, [
          new Response('oops', { status: 503 }),
          new Error('socket hang up'),
          new Response('content'),
        ]);
        expect(result.status).to.equal('ok');
        expect(sleeps).to.deep.equal([1000, 3000]);
      });

      it('should give up as unavailable once the retries are exhausted', async () => {
        const { result, sleeps } = await run(download, [
          new Response(null, { status: 503 }),
          new Response('slow down', { status: 429 }),
          new Response('oops', { status: 503 }),
        ]);
        expect(result).to.deep.equal({ status: 'unavailable', reason: 'download failed (HTTP 503)' });
        expect(sleeps).to.deep.equal([1000, 3000]);
      });

      it('should not retry a definitive answer', async () => {
        const { result, sleeps, unused } = await run(download, [
          new Response('forbidden', { status: 403 }),
          new Response('content'),
        ]);
        expect(result).to.deep.equal({ status: 'error', reason: 'download failed (HTTP 403)' });
        expect(sleeps).to.deep.equal([]);
        expect(unused).to.equal(1);
      });

      it('should not retry a timeout', async () => {
        const timeout = new DOMException('The operation was aborted due to timeout', 'TimeoutError');
        const { result, sleeps, unused } = await run(download, [timeout, new Response('content')]);
        expect(result).to.deep.equal({
          status: 'unavailable',
          reason: 'download failed (The operation was aborted due to timeout)',
        });
        expect(sleeps).to.deep.equal([]);
        expect(unused).to.equal(1);
      });
    });
  }
});
