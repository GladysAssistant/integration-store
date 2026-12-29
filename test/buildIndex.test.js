import { readFileSync } from 'node:fs';

import { expect } from 'chai';

import { buildIndex } from '../src/buildIndex.js';
import { COVER_HEIGHT, COVER_WIDTH, DOCS_LANGUAGES } from '../src/constants.js';
import { createSolidPng, makeFakeJpeg } from './helpers/images.js';

const NOW = '2026-07-13T08:00:00.000Z';
const STORE_BASE_URL = 'https://gladysassistant.github.io/integration-store';

const validManifest = JSON.parse(readFileSync(new URL('./fixtures/valid-manifest.json', import.meta.url), 'utf8'));

/**
 * Build a repository entry as returned by searchRepositoriesByTopic.
 * @param {string} owner - Owner login.
 * @param {string} repo - Repository name.
 * @returns {object} Repository entry.
 */
function repository(owner, repo) {
  return {
    storeSlug: `${owner}/${repo}`,
    owner,
    repo,
    repoUrl: `https://github.com/${owner}/${repo}`,
    defaultBranch: 'main',
    stars: 12,
    createdAt: '2026-01-05T09:00:00.000Z',
    pushedAt: '2026-07-10T12:00:00.000Z',
    ownerAvatarUrl: `https://avatars.githubusercontent.com/${owner}`,
  };
}

/**
 * Build a manifest variant from the reference fixture.
 * @param {object} overrides - Fields to override.
 * @returns {object} Manifest.
 */
function manifest(overrides = {}) {
  return { ...structuredClone(validManifest), ...overrides };
}

/**
 * Fake manifest fetcher backed by a map of slug → result.
 * @param {object} responses - Map of "owner/repo" → fetchManifestFile result.
 * @returns {Function} fetchManifestFile-compatible function.
 */
function fakeManifestFetcher(responses) {
  return async ({ owner, repo }) => responses[`${owner}/${repo}`];
}

/**
 * Fake cover downloader backed by a map of URL → result.
 * @param {object} responses - Map of URL → downloadCover result.
 * @returns {Function} downloadCover-compatible function.
 */
function fakeCoverDownloader(responses = {}) {
  return async ({ url }) => responses[url] ?? { status: 'error', reason: 'download failed (HTTP 404)' };
}

// Valid documentation content, comfortably above the 300 characters minimum.
const DOC_CONTENT = `# Demo integration\n\n${'Install the integration, configure your credentials and enjoy. '.repeat(6)}`;

/**
 * Fake documentation fetcher backed by a map of "owner/repo/lang" → result;
 * any file not listed in the map is served as a valid documentation page.
 * @param {object} responses - Map of "owner/repo/lang" → fetchDocFile result.
 * @returns {Function} fetchDocFile-compatible function.
 */
function fakeDocFetcher(responses = {}) {
  return async ({ owner, repo, lang }) =>
    responses[`${owner}/${repo}/${lang}`] ??
    (DOCS_LANGUAGES.includes(lang) ? { status: 'ok', raw: DOC_CONTENT } : { status: 'not_found' });
}

/**
 * Fake Docker image checker backed by a map of reference → result.
 * @param {object} responses - Map of image reference → checkDockerImage result.
 * @returns {Function} checkDockerImage-compatible function.
 */
function fakeImageChecker(responses = {}) {
  return async ({ reference }) => responses[reference] ?? { status: 'ok' };
}

describe('buildIndex', () => {
  it('should index a valid integration with its re-hosted cover', async () => {
    const goodManifest = manifest({ cover_image: 'https://example.com/cover.jpg' });
    const { index, rejected, coverFiles, docsFiles } = await buildIndex({
      repositories: [repository('john', 'gladys-open-meteo-demo')],
      fetchManifestFile: fakeManifestFetcher({
        'john/gladys-open-meteo-demo': { status: 'ok', raw: JSON.stringify(goodManifest) },
      }),
      checkDockerImage: fakeImageChecker(),
      fetchDocFile: fakeDocFetcher(),
      downloadCover: fakeCoverDownloader({
        'https://example.com/cover.jpg': { status: 'ok', data: makeFakeJpeg(COVER_WIDTH, COVER_HEIGHT) },
      }),
      storeBaseUrl: STORE_BASE_URL,
      now: NOW,
    });

    expect(index).to.deep.equal({
      index_format: 1,
      generated_at: NOW,
      integrations: [
        {
          store_slug: 'john/gladys-open-meteo-demo',
          repo_url: 'https://github.com/john/gladys-open-meteo-demo',
          entry_url: `${STORE_BASE_URL}/integrations/john--gladys-open-meteo-demo.json`,
          manifest: goodManifest,
          cover_url: `${STORE_BASE_URL}/covers/john--gladys-open-meteo-demo.jpg`,
          docs: {
            en: `${STORE_BASE_URL}/docs/john--gladys-open-meteo-demo/en.md`,
            fr: `${STORE_BASE_URL}/docs/john--gladys-open-meteo-demo/fr.md`,
          },
          github: {
            stars: 12,
            pushed_at: '2026-07-10T12:00:00.000Z',
            owner_avatar_url: 'https://avatars.githubusercontent.com/john',
          },
          categories: ['environment'],
          countries: [],
          first_seen_at: NOW,
        },
      ],
    });
    expect(rejected).to.deep.equal([]);
    expect(coverFiles.map((f) => f.fileName)).to.deep.equal(['john--gladys-open-meteo-demo.jpg']);
    expect(docsFiles).to.deep.equal([
      { fileName: 'john--gladys-open-meteo-demo/en.md', data: Buffer.from(DOC_CONTENT, 'utf8') },
      { fileName: 'john--gladys-open-meteo-demo/fr.md', data: Buffer.from(DOC_CONTENT, 'utf8') },
    ]);
  });

  it('should reject an integration whose documentation file is missing', async () => {
    const goodManifest = manifest();
    const { index, rejected, docsFiles } = await buildIndex({
      repositories: [repository('nora', 'no-docs')],
      fetchManifestFile: fakeManifestFetcher({ 'nora/no-docs': { status: 'ok', raw: JSON.stringify(goodManifest) } }),
      checkDockerImage: fakeImageChecker(),
      fetchDocFile: fakeDocFetcher({ 'nora/no-docs/fr': { status: 'not_found' } }),
      downloadCover: fakeCoverDownloader(),
      storeBaseUrl: STORE_BASE_URL,
      now: NOW,
    });
    expect(index.integrations).to.deep.equal([]);
    expect(docsFiles).to.deep.equal([]);
    expect(rejected).to.deep.equal([
      {
        store_slug: 'nora/no-docs',
        level: 'error',
        reason: 'docs/fr.md: file not found — user documentation is mandatory',
        checked_at: NOW,
      },
    ]);
  });

  it('should index the optional documentation languages when present', async () => {
    const goodManifest = manifest();
    const { index, rejected, docsFiles } = await buildIndex({
      repositories: [repository('nora', 'polyglot')],
      fetchManifestFile: fakeManifestFetcher({ 'nora/polyglot': { status: 'ok', raw: JSON.stringify(goodManifest) } }),
      checkDockerImage: fakeImageChecker(),
      fetchDocFile: fakeDocFetcher({
        'nora/polyglot/de': { status: 'ok', raw: `${DOC_CONTENT} (de)` },
        'nora/polyglot/es': { status: 'ok', raw: `${DOC_CONTENT} (es)` },
      }),
      downloadCover: fakeCoverDownloader(),
      storeBaseUrl: STORE_BASE_URL,
      now: NOW,
    });
    expect(rejected.filter((entry) => entry.reason.startsWith('docs/'))).to.deep.equal([]);
    expect(index.integrations[0].docs).to.deep.equal({
      en: `${STORE_BASE_URL}/docs/nora--polyglot/en.md`,
      fr: `${STORE_BASE_URL}/docs/nora--polyglot/fr.md`,
      de: `${STORE_BASE_URL}/docs/nora--polyglot/de.md`,
      es: `${STORE_BASE_URL}/docs/nora--polyglot/es.md`,
    });
    expect(docsFiles).to.deep.equal([
      { fileName: 'nora--polyglot/en.md', data: Buffer.from(DOC_CONTENT, 'utf8') },
      { fileName: 'nora--polyglot/fr.md', data: Buffer.from(DOC_CONTENT, 'utf8') },
      { fileName: 'nora--polyglot/de.md', data: Buffer.from(`${DOC_CONTENT} (de)`, 'utf8') },
      { fileName: 'nora--polyglot/es.md', data: Buffer.from(`${DOC_CONTENT} (es)`, 'utf8') },
    ]);
  });

  it('should skip an optional documentation language that is too short or fails to download, with a warning', async () => {
    const goodManifest = manifest();
    const { index, rejected, docsFiles } = await buildIndex({
      repositories: [repository('nora', 'half-polyglot')],
      fetchManifestFile: fakeManifestFetcher({
        'nora/half-polyglot': { status: 'ok', raw: JSON.stringify(goodManifest) },
      }),
      checkDockerImage: fakeImageChecker(),
      fetchDocFile: fakeDocFetcher({
        'nora/half-polyglot/de': { status: 'ok', raw: '  # TODO  ' },
        'nora/half-polyglot/es': { status: 'error', reason: 'download failed (HTTP 500)' },
      }),
      downloadCover: fakeCoverDownloader(),
      storeBaseUrl: STORE_BASE_URL,
      now: NOW,
    });
    expect(index.integrations).to.have.lengthOf(1);
    expect(index.integrations[0].docs).to.deep.equal({
      en: `${STORE_BASE_URL}/docs/nora--half-polyglot/en.md`,
      fr: `${STORE_BASE_URL}/docs/nora--half-polyglot/fr.md`,
    });
    expect(docsFiles.map((file) => file.fileName)).to.deep.equal([
      'nora--half-polyglot/en.md',
      'nora--half-polyglot/fr.md',
    ]);
    expect(rejected.filter((entry) => entry.reason.startsWith('docs/'))).to.deep.equal([
      {
        store_slug: 'nora/half-polyglot',
        level: 'warning',
        reason:
          'docs/de.md: must hold at least 300 characters of user documentation — indexed without the de documentation',
        checked_at: NOW,
      },
      {
        store_slug: 'nora/half-polyglot',
        level: 'warning',
        reason: 'docs/es.md: download failed (HTTP 500) — indexed without the es documentation',
        checked_at: NOW,
      },
    ]);
  });

  it('should reject an integration whose documentation is too short', async () => {
    const goodManifest = manifest();
    const { index, rejected } = await buildIndex({
      repositories: [repository('nora', 'thin-docs')],
      fetchManifestFile: fakeManifestFetcher({ 'nora/thin-docs': { status: 'ok', raw: JSON.stringify(goodManifest) } }),
      checkDockerImage: fakeImageChecker(),
      fetchDocFile: fakeDocFetcher({ 'nora/thin-docs/en': { status: 'ok', raw: '  # TODO  ' } }),
      downloadCover: fakeCoverDownloader(),
      storeBaseUrl: STORE_BASE_URL,
      now: NOW,
    });
    expect(index.integrations).to.deep.equal([]);
    expect(rejected).to.deep.equal([
      {
        store_slug: 'nora/thin-docs',
        level: 'error',
        reason: 'docs/en.md: must hold at least 300 characters of user documentation',
        checked_at: NOW,
      },
    ]);
  });

  it('should reject an integration whose documentation fails to download', async () => {
    const goodManifest = manifest();
    const { index, rejected } = await buildIndex({
      repositories: [repository('nora', 'flaky-docs')],
      fetchManifestFile: fakeManifestFetcher({
        'nora/flaky-docs': { status: 'ok', raw: JSON.stringify(goodManifest) },
      }),
      checkDockerImage: fakeImageChecker(),
      fetchDocFile: fakeDocFetcher({ 'nora/flaky-docs/en': { status: 'error', reason: 'download failed (HTTP 500)' } }),
      downloadCover: fakeCoverDownloader(),
      storeBaseUrl: STORE_BASE_URL,
      now: NOW,
    });
    expect(index.integrations).to.deep.equal([]);
    expect(rejected).to.deep.equal([
      {
        store_slug: 'nora/flaky-docs',
        level: 'error',
        reason: 'docs/en.md: download failed (HTTP 500)',
        checked_at: NOW,
      },
    ]);
  });

  it('should keep the png extension of a png cover', async () => {
    const goodManifest = manifest({ cover_image: 'https://example.com/cover.png' });
    const { coverFiles, index } = await buildIndex({
      repositories: [repository('john', 'demo')],
      fetchManifestFile: fakeManifestFetcher({ 'john/demo': { status: 'ok', raw: JSON.stringify(goodManifest) } }),
      checkDockerImage: fakeImageChecker(),
      fetchDocFile: fakeDocFetcher(),
      downloadCover: fakeCoverDownloader({
        'https://example.com/cover.png': { status: 'ok', data: createSolidPng(COVER_WIDTH, COVER_HEIGHT, [1, 2, 3]) },
      }),
      storeBaseUrl: STORE_BASE_URL,
      now: NOW,
    });
    expect(coverFiles.map((f) => f.fileName)).to.deep.equal(['john--demo.png']);
    expect(index.integrations[0].cover_url).to.equal(`${STORE_BASE_URL}/covers/john--demo.png`);
  });

  it('should index with a placeholder and a warning when the cover is missing', async () => {
    const noCover = manifest();
    delete noCover.cover_image;
    const { index, rejected, coverFiles } = await buildIndex({
      repositories: [repository('bob', 'no-cover')],
      fetchManifestFile: fakeManifestFetcher({ 'bob/no-cover': { status: 'ok', raw: JSON.stringify(noCover) } }),
      checkDockerImage: fakeImageChecker(),
      fetchDocFile: fakeDocFetcher(),
      downloadCover: fakeCoverDownloader(),
      storeBaseUrl: STORE_BASE_URL,
      now: NOW,
    });
    expect(index.integrations).to.have.lengthOf(1);
    expect(index.integrations[0].cover_url).to.equal(`${STORE_BASE_URL}/covers/placeholder.png`);
    expect(rejected).to.deep.equal([
      {
        store_slug: 'bob/no-cover',
        level: 'warning',
        reason: 'cover_image: missing — placeholder used',
        checked_at: NOW,
      },
    ]);
    expect(coverFiles).to.deep.equal([]);
  });

  it('should index with a placeholder and a warning when the cover is invalid', async () => {
    const badCover = manifest({ cover_image: 'https://example.com/big.jpg' });
    const { index, rejected } = await buildIndex({
      repositories: [repository('carol', 'bad-cover')],
      fetchManifestFile: fakeManifestFetcher({ 'carol/bad-cover': { status: 'ok', raw: JSON.stringify(badCover) } }),
      checkDockerImage: fakeImageChecker(),
      fetchDocFile: fakeDocFetcher(),
      downloadCover: fakeCoverDownloader({
        'https://example.com/big.jpg': { status: 'ok', data: createSolidPng(1200, 800, [0, 0, 0]) },
      }),
      storeBaseUrl: STORE_BASE_URL,
      now: NOW,
    });
    expect(index.integrations[0].cover_url).to.equal(`${STORE_BASE_URL}/covers/placeholder.png`);
    expect(rejected).to.deep.equal([
      {
        store_slug: 'carol/bad-cover',
        level: 'warning',
        reason: 'cover_image: expected 800x534, got 1200x800 — placeholder used',
        checked_at: NOW,
      },
    ]);
  });

  it('should index with a placeholder and a warning when the cover download fails', async () => {
    const badCover = manifest({ cover_image: 'https://example.com/gone.jpg' });
    const { rejected } = await buildIndex({
      repositories: [repository('carol', 'gone-cover')],
      fetchManifestFile: fakeManifestFetcher({ 'carol/gone-cover': { status: 'ok', raw: JSON.stringify(badCover) } }),
      checkDockerImage: fakeImageChecker(),
      fetchDocFile: fakeDocFetcher(),
      downloadCover: fakeCoverDownloader(),
      storeBaseUrl: STORE_BASE_URL,
      now: NOW,
    });
    expect(rejected).to.deep.equal([
      {
        store_slug: 'carol/gone-cover',
        level: 'warning',
        reason: 'cover_image: download failed (HTTP 404) — placeholder used',
        checked_at: NOW,
      },
    ]);
  });

  it('should reject a repository without manifest file', async () => {
    const { index, rejected } = await buildIndex({
      repositories: [repository('eve', 'no-manifest')],
      fetchManifestFile: fakeManifestFetcher({ 'eve/no-manifest': { status: 'not_found' } }),
      checkDockerImage: fakeImageChecker(),
      fetchDocFile: fakeDocFetcher(),
      downloadCover: fakeCoverDownloader(),
      storeBaseUrl: STORE_BASE_URL,
      now: NOW,
    });
    expect(index.integrations).to.deep.equal([]);
    expect(rejected).to.deep.equal([
      {
        store_slug: 'eve/no-manifest',
        level: 'error',
        reason: 'gladys-assistant-integration.json: file not found at the root of the default branch',
        checked_at: NOW,
      },
    ]);
  });

  it('should reject a manifest that fails to download', async () => {
    const { rejected } = await buildIndex({
      repositories: [repository('heidi', 'flaky')],
      fetchManifestFile: fakeManifestFetcher({
        'heidi/flaky': { status: 'error', reason: 'download failed (HTTP 500)' },
      }),
      checkDockerImage: fakeImageChecker(),
      fetchDocFile: fakeDocFetcher(),
      downloadCover: fakeCoverDownloader(),
      storeBaseUrl: STORE_BASE_URL,
      now: NOW,
    });
    expect(rejected).to.deep.equal([
      {
        store_slug: 'heidi/flaky',
        level: 'error',
        reason: 'gladys-assistant-integration.json: download failed (HTTP 500)',
        checked_at: NOW,
      },
    ]);
  });

  it('should reject a manifest with invalid JSON', async () => {
    const { rejected } = await buildIndex({
      repositories: [repository('frank', 'broken-json')],
      fetchManifestFile: fakeManifestFetcher({ 'frank/broken-json': { status: 'ok', raw: '{ not json' } }),
      checkDockerImage: fakeImageChecker(),
      fetchDocFile: fakeDocFetcher(),
      downloadCover: fakeCoverDownloader(),
      storeBaseUrl: STORE_BASE_URL,
      now: NOW,
    });
    expect(rejected).to.deep.equal([
      {
        store_slug: 'frank/broken-json',
        level: 'error',
        reason: 'gladys-assistant-integration.json: invalid JSON',
        checked_at: NOW,
      },
    ]);
  });

  it('should reject an invalid manifest with the validation reasons', async () => {
    const badManifest = manifest({ version: '1.2' });
    const { rejected } = await buildIndex({
      repositories: [repository('dave', 'bad-semver')],
      fetchManifestFile: fakeManifestFetcher({ 'dave/bad-semver': { status: 'ok', raw: JSON.stringify(badManifest) } }),
      checkDockerImage: fakeImageChecker(),
      fetchDocFile: fakeDocFetcher(),
      downloadCover: fakeCoverDownloader(),
      storeBaseUrl: STORE_BASE_URL,
      now: NOW,
    });
    expect(rejected).to.deep.equal([
      {
        store_slug: 'dave/bad-semver',
        level: 'error',
        reason: 'manifest.version: must be valid semver',
        checked_at: NOW,
      },
    ]);
  });

  it('should reject an integration whose Docker image does not exist', async () => {
    const goodManifest = manifest();
    const { index, rejected } = await buildIndex({
      repositories: [repository('mallory', 'ghost-image')],
      fetchManifestFile: fakeManifestFetcher({
        'mallory/ghost-image': { status: 'ok', raw: JSON.stringify(goodManifest) },
      }),
      checkDockerImage: fakeImageChecker({
        [goodManifest.docker_image]: {
          status: 'error',
          reason: 'image not found on registry "ghcr.io" (HTTP 404)',
        },
      }),
      fetchDocFile: fakeDocFetcher(),
      downloadCover: fakeCoverDownloader(),
      storeBaseUrl: STORE_BASE_URL,
      now: NOW,
    });
    expect(index.integrations).to.deep.equal([]);
    expect(rejected).to.deep.equal([
      {
        store_slug: 'mallory/ghost-image',
        level: 'error',
        reason: 'docker_image: image not found on registry "ghcr.io" (HTTP 404)',
        checked_at: NOW,
      },
    ]);
  });

  it('should index with a warning when the Docker image cannot be verified', async () => {
    const goodManifest = manifest({ cover_image: 'https://example.com/cover.jpg' });
    const { index, rejected } = await buildIndex({
      repositories: [repository('grace', 'flaky-registry')],
      fetchManifestFile: fakeManifestFetcher({
        'grace/flaky-registry': { status: 'ok', raw: JSON.stringify(goodManifest) },
      }),
      checkDockerImage: fakeImageChecker({
        [goodManifest.docker_image]: { status: 'unverified', reason: 'registry check failed (HTTP 503)' },
      }),
      fetchDocFile: fakeDocFetcher(),
      downloadCover: fakeCoverDownloader({
        'https://example.com/cover.jpg': { status: 'ok', data: makeFakeJpeg(COVER_WIDTH, COVER_HEIGHT) },
      }),
      storeBaseUrl: STORE_BASE_URL,
      now: NOW,
    });
    expect(index.integrations).to.have.lengthOf(1);
    expect(rejected).to.deep.equal([
      {
        store_slug: 'grace/flaky-registry',
        level: 'warning',
        reason: 'docker_image: registry check failed (HTTP 503) — indexed without image verification',
        checked_at: NOW,
      },
    ]);
  });

  it('should reject an integration whose sub-container image does not exist', async () => {
    const goodManifest = manifest();
    const { index, rejected } = await buildIndex({
      repositories: [repository('mallory', 'ghost-sub-image')],
      fetchManifestFile: fakeManifestFetcher({
        'mallory/ghost-sub-image': { status: 'ok', raw: JSON.stringify(goodManifest) },
      }),
      checkDockerImage: fakeImageChecker({
        [goodManifest.containers[0].docker_image]: {
          status: 'error',
          reason: 'image not found on registry "registry-1.docker.io" (HTTP 404)',
        },
      }),
      fetchDocFile: fakeDocFetcher(),
      downloadCover: fakeCoverDownloader(),
      storeBaseUrl: STORE_BASE_URL,
      now: NOW,
    });
    expect(index.integrations).to.deep.equal([]);
    expect(rejected).to.deep.equal([
      {
        store_slug: 'mallory/ghost-sub-image',
        level: 'error',
        reason: 'containers.0.docker_image: image not found on registry "registry-1.docker.io" (HTTP 404)',
        checked_at: NOW,
      },
    ]);
  });

  it('should index with a warning when a sub-container image cannot be verified', async () => {
    const goodManifest = manifest({ cover_image: 'https://example.com/cover.jpg' });
    const { index, rejected } = await buildIndex({
      repositories: [repository('grace', 'flaky-sub-registry')],
      fetchManifestFile: fakeManifestFetcher({
        'grace/flaky-sub-registry': { status: 'ok', raw: JSON.stringify(goodManifest) },
      }),
      checkDockerImage: fakeImageChecker({
        [goodManifest.containers[0].docker_image]: { status: 'unverified', reason: 'registry check failed (HTTP 503)' },
      }),
      fetchDocFile: fakeDocFetcher(),
      downloadCover: fakeCoverDownloader({
        'https://example.com/cover.jpg': { status: 'ok', data: makeFakeJpeg(COVER_WIDTH, COVER_HEIGHT) },
      }),
      storeBaseUrl: STORE_BASE_URL,
      now: NOW,
    });
    expect(index.integrations).to.have.lengthOf(1);
    expect(rejected).to.deep.equal([
      {
        store_slug: 'grace/flaky-sub-registry',
        level: 'warning',
        reason: 'containers.0.docker_image: registry check failed (HTTP 503) — indexed without image verification',
        checked_at: NOW,
      },
    ]);
  });

  describe('categories', () => {
    /**
     * Build the fetcher set of a single-repository run.
     * @param {string} slug - "owner/repo" of the repository.
     * @param {object} manifestContent - Manifest served for the repository.
     * @returns {object} buildIndex options minus repositories.
     */
    function fetchersFor(slug, manifestContent) {
      return {
        fetchManifestFile: fakeManifestFetcher({ [slug]: { status: 'ok', raw: JSON.stringify(manifestContent) } }),
        checkDockerImage: fakeImageChecker(),
        fetchDocFile: fakeDocFetcher(),
        downloadCover: fakeCoverDownloader(),
        storeBaseUrl: STORE_BASE_URL,
        now: NOW,
      };
    }

    it('should drop unknown manifest keys with a warning but publish the manifest verbatim', async () => {
      const newerVocabulary = manifest({ categories: ['environment', 'spaceships'] });
      delete newerVocabulary.cover_image;
      const { index, rejected } = await buildIndex({
        repositories: [repository('john', 'newer-vocabulary')],
        ...fetchersFor('john/newer-vocabulary', newerVocabulary),
      });
      expect(index.integrations[0].categories).to.deep.equal(['environment']);
      // The manifest is published verbatim: each Gladys core re-filters
      // against the vocabulary it knows at install time.
      expect(index.integrations[0].manifest.categories).to.deep.equal(['environment', 'spaceships']);
      const reasons = rejected.map((entry) => entry.reason);
      expect(reasons.some((reason) => reason.includes('unknown key(s) "spaceships" dropped'))).to.equal(true);
      expect(rejected.every((entry) => entry.level === 'warning')).to.equal(true);
    });

    it('should categorize a manifest declaring nothing through the fallback mapping, without warning', async () => {
      const legacyManifest = manifest({ cover_image: 'https://example.com/cover.jpg' });
      delete legacyManifest.categories;
      const { index, rejected } = await buildIndex({
        repositories: [repository('john', 'legacy')],
        ...fetchersFor('john/legacy', legacyManifest),
        downloadCover: fakeCoverDownloader({
          'https://example.com/cover.jpg': { status: 'ok', data: makeFakeJpeg(COVER_WIDTH, COVER_HEIGHT) },
        }),
        categoryFallback: { 'john/legacy': ['climate', 'energy'] },
      });
      expect(index.integrations[0].categories).to.deep.equal(['climate', 'energy']);
      expect(rejected).to.deep.equal([]);
    });

    it('should append the category additions of the store_slug to the declared categories', async () => {
      const declaring = manifest({ categories: ['energy'] });
      delete declaring.cover_image;
      const { index } = await buildIndex({
        repositories: [repository('john', 'charger')],
        ...fetchersFor('john/charger', declaring),
        categoryAdditions: { 'john/charger': ['vehicles'] },
      });
      expect(index.integrations[0].categories).to.deep.equal(['energy', 'vehicles']);
      // The manifest is published verbatim: the addition lives at the index level.
      expect(index.integrations[0].manifest.categories).to.deep.equal(['energy']);
    });

    it('should index an uncategorized integration with an author-facing warning', async () => {
      const uncategorizedManifest = manifest();
      delete uncategorizedManifest.categories;
      delete uncategorizedManifest.cover_image;
      const { index, rejected } = await buildIndex({
        repositories: [repository('john', 'uncategorized')],
        ...fetchersFor('john/uncategorized', uncategorizedManifest),
      });
      expect(index.integrations[0].categories).to.deep.equal([]);
      const reasons = rejected.map((entry) => entry.reason);
      expect(reasons.some((reason) => reason.includes('uncategorized'))).to.equal(true);
      expect(rejected.every((entry) => entry.level === 'warning')).to.equal(true);
    });
  });

  describe('countries', () => {
    /**
     * Build the fetcher set of a single-repository run.
     * @param {string} slug - "owner/repo" of the repository.
     * @param {object} manifestContent - Manifest served for the repository.
     * @returns {object} buildIndex options minus repositories.
     */
    function fetchersFor(slug, manifestContent) {
      return {
        fetchManifestFile: fakeManifestFetcher({ [slug]: { status: 'ok', raw: JSON.stringify(manifestContent) } }),
        checkDockerImage: fakeImageChecker(),
        fetchDocFile: fakeDocFetcher(),
        downloadCover: fakeCoverDownloader(),
        storeBaseUrl: STORE_BASE_URL,
        now: NOW,
      };
    }

    it('should publish the declared countries at the index level, winning over the fallback mapping', async () => {
      const regional = manifest({ gladys_version: '>=5.3.0', countries: ['FR', 'BE'] });
      delete regional.cover_image;
      const { index, rejected } = await buildIndex({
        repositories: [repository('john', 'regional')],
        ...fetchersFor('john/regional', regional),
        countryFallback: { 'john/regional': ['CA'] },
      });
      expect(index.integrations[0].countries).to.deep.equal(['FR', 'BE']);
      // the cover placeholder warning is the only degradation: countries never warn
      expect(rejected.every((entry) => entry.level === 'warning')).to.equal(true);
      expect(rejected.some((entry) => entry.reason.includes('countries'))).to.equal(false);
    });

    it('should resolve the countries of a manifest declaring nothing through the fallback mapping', async () => {
      const legacy = manifest();
      delete legacy.cover_image;
      const { index } = await buildIndex({
        repositories: [repository('john', 'legacy')],
        ...fetchersFor('john/legacy', legacy),
        countryFallback: { 'john/legacy': ['CA'] },
      });
      expect(index.integrations[0].countries).to.deep.equal(['CA']);
    });
  });

  describe('first_seen_at', () => {
    // Date stamped by mistake on integrations that were already indexed.
    const RESET_AT = '2026-07-12T23:46:25.254Z';

    const noCoverManifest = () => {
      const m = manifest();
      delete m.cover_image;
      return m;
    };

    /**
     * Build the buildIndex options of a single-repository run.
     * @param {object} repo - Repository entry.
     * @returns {object} buildIndex options minus previousIndex.
     */
    function optionsFor(repo) {
      return {
        repositories: [repo],
        fetchManifestFile: fakeManifestFetcher({
          [repo.storeSlug]: { status: 'ok', raw: JSON.stringify(noCoverManifest()) },
        }),
        checkDockerImage: fakeImageChecker(),
        fetchDocFile: fakeDocFetcher(),
        downloadCover: fakeCoverDownloader(),
        storeBaseUrl: STORE_BASE_URL,
        now: NOW,
      };
    }

    it('should stamp a slug the previous index does not know with the crawl date', async () => {
      const { index } = await buildIndex({
        ...optionsFor(repository('john', 'brand-new')),
        previousIndex: { generated_at: '2026-07-13T07:00:00.000Z', integrations: [] },
      });
      expect(index.integrations[0].first_seen_at).to.equal(NOW);
    });

    it('should carry the first_seen_at of the previous index over, never recomputing it', async () => {
      const { index } = await buildIndex({
        ...optionsFor(repository('john', 'already-indexed')),
        previousIndex: {
          generated_at: '2026-07-13T07:00:00.000Z',
          integrations: [{ store_slug: 'john/already-indexed', first_seen_at: '2026-03-01T00:00:00.000Z' }],
        },
      });
      expect(index.integrations[0].first_seen_at).to.equal('2026-03-01T00:00:00.000Z');
    });

    it('should backfill an entry predating the field from the repository creation date', async () => {
      const { index } = await buildIndex({
        ...optionsFor(repository('john', 'pre-phase-a')),
        previousIndex: {
          generated_at: '2026-07-13T07:00:00.000Z',
          integrations: [{ store_slug: 'john/pre-phase-a' }],
        },
      });
      expect(index.integrations[0].first_seen_at).to.equal('2026-01-05T09:00:00.000Z');
    });

    it('should backfill from the previous index generated_at when the creation date is unavailable', async () => {
      const repo = repository('john', 'pre-phase-a');
      delete repo.createdAt;
      const { index } = await buildIndex({
        ...optionsFor(repo),
        previousIndex: {
          generated_at: '2026-07-13T07:00:00.000Z',
          integrations: [{ store_slug: 'john/pre-phase-a' }],
        },
      });
      expect(index.integrations[0].first_seen_at).to.equal('2026-07-13T07:00:00.000Z');
    });

    it('should backfill with the crawl date as a last resort', async () => {
      const repo = repository('john', 'pre-phase-a');
      delete repo.createdAt;
      const { index } = await buildIndex({
        ...optionsFor(repo),
        previousIndex: { integrations: [{ store_slug: 'john/pre-phase-a' }] },
      });
      expect(index.integrations[0].first_seen_at).to.equal(NOW);
    });

    it('should stamp every entry with the crawl date when no index was ever published', async () => {
      const { index } = await buildIndex({
        ...optionsFor(repository('john', 'first-crawl')),
        previousIndex: null,
      });
      expect(index.integrations[0].first_seen_at).to.equal(NOW);
    });

    it('should give its date back to an integration that left the index and comes back', async () => {
      const { index, firstSeen } = await buildIndex({
        ...optionsFor(repository('john', 'back-again')),
        previousIndex: { generated_at: '2026-07-13T07:00:00.000Z', integrations: [] },
        previousFirstSeen: { 'john/back-again': '2026-03-01T00:00:00.000Z' },
      });
      expect(index.integrations[0].first_seen_at).to.equal('2026-03-01T00:00:00.000Z');
      expect(firstSeen).to.deep.equal({ 'john/back-again': '2026-03-01T00:00:00.000Z' });
    });

    it('should publish the dates of every integration ever indexed, sorted, the absent ones included', async () => {
      const { firstSeen } = await buildIndex({
        ...optionsFor(repository('john', 'brand-new')),
        previousIndex: {
          generated_at: '2026-07-13T07:00:00.000Z',
          integrations: [
            { store_slug: 'zoe/in-previous-index', first_seen_at: '2026-04-01T00:00:00.000Z' },
            { store_slug: 'zoe/undated' },
          ],
        },
        previousFirstSeen: { 'adam/long-gone': '2026-02-01T00:00:00.000Z' },
      });
      expect(Object.entries(firstSeen)).to.deep.equal([
        ['adam/long-gone', '2026-02-01T00:00:00.000Z'],
        ['john/brand-new', NOW],
        ['zoe/in-previous-index', '2026-04-01T00:00:00.000Z'],
      ]);
    });

    it('should restore a corrected date in the index and in the published dates', async () => {
      const { index, firstSeen } = await buildIndex({
        ...optionsFor(repository('john', 'reset-by-mistake')),
        previousIndex: {
          generated_at: '2026-07-13T07:00:00.000Z',
          integrations: [{ store_slug: 'john/reset-by-mistake', first_seen_at: RESET_AT }],
        },
        previousFirstSeen: { 'john/reset-by-mistake': RESET_AT },
        firstSeenCorrections: [{ published: RESET_AT, dates: { 'john/reset-by-mistake': '2026-03-01T00:00:00.000Z' } }],
      });
      expect(index.integrations[0].first_seen_at).to.equal('2026-03-01T00:00:00.000Z');
      expect(firstSeen).to.deep.equal({ 'john/reset-by-mistake': '2026-03-01T00:00:00.000Z' });
    });

    it('should let an unblocked integration start over, on its first crawl and on the next ones', async () => {
      const firstSeenCorrections = [{ published: RESET_AT, dates: { 'john/unblocked': '2026-03-01T00:00:00.000Z' } }];
      const first = await buildIndex({
        ...optionsFor(repository('john', 'unblocked')),
        previousIndex: { generated_at: '2026-07-13T07:00:00.000Z', integrations: [] },
        firstSeenCorrections,
      });
      expect(first.index.integrations[0].first_seen_at).to.equal(NOW);
      const next = await buildIndex({
        ...optionsFor(repository('john', 'unblocked')),
        now: '2026-07-13T09:00:00.000Z',
        previousIndex: first.index,
        previousFirstSeen: first.firstSeen,
        firstSeenCorrections,
      });
      expect(next.index.integrations[0].first_seen_at).to.equal(NOW);
      expect(next.firstSeen).to.deep.equal({ 'john/unblocked': NOW });
    });

    it('should forget the date of a blocked integration', async () => {
      const { firstSeen } = await buildIndex({
        ...optionsFor(repository('mallory', 'evil')),
        previousFirstSeen: { 'mallory/evil': '2026-02-01T00:00:00.000Z' },
        blocklist: { repositories: {}, owners: { mallory: { reason: 'fraud', reference: 'https://example.com' } } },
      });
      expect(firstSeen).to.deep.equal({});
    });
  });

  describe('transient download failures', () => {
    const UNAVAILABLE = { status: 'unavailable', reason: 'download failed (HTTP 503)' };
    const COVER_URL = 'https://example.com/cover.jpg';
    const FIRST_SEEN_AT = '2026-03-01T00:00:00.000Z';
    const previousEntry = {
      store_slug: 'john/demo',
      manifest: manifest({ version: '0.9.0' }),
      cover_url: `${STORE_BASE_URL}/covers/john--demo.jpg`,
      docs: {
        en: `${STORE_BASE_URL}/docs/john--demo/en.md`,
        fr: `${STORE_BASE_URL}/docs/john--demo/fr.md`,
        de: `${STORE_BASE_URL}/docs/john--demo/de.md`,
      },
      first_seen_at: FIRST_SEEN_AT,
    };

    /**
     * Index john/demo, every download succeeding unless overridden.
     * @param {object} [overrides] - buildIndex options to override.
     * @returns {Promise<object>} buildIndex result.
     */
    function build(overrides = {}) {
      return buildIndex({
        repositories: [repository('john', 'demo')],
        fetchManifestFile: async () => ({ status: 'ok', raw: JSON.stringify(manifest({ cover_image: COVER_URL })) }),
        fetchDocFile: fakeDocFetcher(),
        checkDockerImage: fakeImageChecker(),
        downloadCover: async () => ({ status: 'ok', data: makeFakeJpeg(COVER_WIDTH, COVER_HEIGHT) }),
        storeBaseUrl: STORE_BASE_URL,
        now: NOW,
        previousIndex: { generated_at: '2026-07-13T07:00:00.000Z', integrations: [previousEntry] },
        ...overrides,
      });
    }

    const reasons = (rejected) => rejected.map(({ level, reason }) => ({ level, reason }));

    it('should keep the previous entry when the manifest is unavailable', async () => {
      const { index, rejected, coverFiles, docsFiles } = await build({ fetchManifestFile: async () => UNAVAILABLE });
      expect(index.integrations).to.deep.equal([previousEntry]);
      expect(coverFiles).to.deep.equal([]);
      expect(docsFiles).to.deep.equal([]);
      expect(reasons(rejected)).to.deep.equal([
        {
          level: 'warning',
          reason: 'gladys-assistant-integration.json: download failed (HTTP 503) — previously published entry kept',
        },
      ]);
    });

    it('should keep the previous entry when a mandatory documentation file is unavailable', async () => {
      const { index, rejected } = await build({ fetchDocFile: fakeDocFetcher({ 'john/demo/fr': UNAVAILABLE }) });
      expect(index.integrations).to.deep.equal([previousEntry]);
      expect(reasons(rejected)).to.deep.equal([
        { level: 'warning', reason: 'docs/fr.md: download failed (HTTP 503) — previously published entry kept' },
      ]);
    });

    it('should reject an integration that was not published yet', async () => {
      const unavailable = {
        'gladys-assistant-integration.json': { fetchManifestFile: async () => UNAVAILABLE },
        'docs/en.md': { fetchDocFile: fakeDocFetcher({ 'john/demo/en': UNAVAILABLE }) },
      };
      for (const [file, overrides] of Object.entries(unavailable)) {
        const { index, rejected } = await build({ ...overrides, previousIndex: null });
        expect(index.integrations).to.deep.equal([]);
        expect(reasons(rejected)).to.deep.equal([{ level: 'error', reason: `${file}: download failed (HTTP 503)` }]);
      }
    });

    it('should still remove a published integration on a definitive answer', async () => {
      const { index, firstSeen } = await build({ fetchManifestFile: async () => ({ status: 'not_found' }) });
      expect(index.integrations).to.deep.equal([]);
      expect(firstSeen).to.deep.equal({ 'john/demo': FIRST_SEEN_AT });
    });

    it('should keep the previous optional documentation when it is unavailable', async () => {
      const { index, rejected } = await build({
        fetchDocFile: fakeDocFetcher({ 'john/demo/de': UNAVAILABLE, 'john/demo/es': UNAVAILABLE }),
      });
      expect(index.integrations[0].manifest.version).to.equal(validManifest.version);
      expect(index.integrations[0].docs).to.deep.equal(previousEntry.docs);
      expect(reasons(rejected)).to.deep.equal([
        { level: 'warning', reason: 'docs/de.md: download failed (HTTP 503) — previously published version kept' },
        {
          level: 'warning',
          reason: 'docs/es.md: download failed (HTTP 503) — indexed without the es documentation',
        },
      ]);
    });

    it('should keep the previous cover when it is unavailable', async () => {
      const { index, rejected, coverFiles } = await build({ downloadCover: async () => UNAVAILABLE });
      expect(index.integrations[0].cover_url).to.equal(previousEntry.cover_url);
      expect(coverFiles).to.deep.equal([]);
      expect(reasons(rejected)).to.deep.equal([
        {
          level: 'warning',
          reason: 'cover_image: download failed (HTTP 503) — previously published cover kept',
        },
      ]);
    });

    it('should use the placeholder when no cover was published before', async () => {
      const { index, rejected } = await build({ downloadCover: async () => UNAVAILABLE, previousIndex: null });
      expect(index.integrations[0].cover_url).to.equal(`${STORE_BASE_URL}/covers/placeholder.png`);
      expect(reasons(rejected)).to.deep.equal([
        { level: 'warning', reason: 'cover_image: download failed (HTTP 503) — placeholder used' },
      ]);
    });
  });

  it('should produce a deterministic output sorted by store_slug regardless of input order', async () => {
    const manifestA = manifest();
    delete manifestA.cover_image;
    // No sub-container: only the main image goes through the registry check.
    delete manifestA.containers;
    const repositories = [repository('zoe', 'z-repo'), repository('adam', 'a-repo')];
    const fetchers = {
      fetchManifestFile: fakeManifestFetcher({
        'zoe/z-repo': { status: 'ok', raw: JSON.stringify(manifestA) },
        'adam/a-repo': { status: 'ok', raw: JSON.stringify(manifestA) },
      }),
      checkDockerImage: fakeImageChecker(),
      fetchDocFile: fakeDocFetcher(),
      downloadCover: fakeCoverDownloader(),
      storeBaseUrl: STORE_BASE_URL,
      now: NOW,
    };
    const first = await buildIndex({ repositories, ...fetchers });
    const second = await buildIndex({ repositories: [...repositories].reverse(), ...fetchers });
    expect(first.index.integrations.map((i) => i.store_slug)).to.deep.equal(['adam/a-repo', 'zoe/z-repo']);
    expect(second.index).to.deep.equal(first.index);
    expect(second.rejected).to.deep.equal(first.rejected);
  });

  it('should produce the same output indexed concurrently as sequentially, whatever answers first', async () => {
    const coverUrl = 'https://example.com/cover.jpg';
    const withCover = manifest({ cover_image: coverUrl });
    const withoutCover = manifest();
    delete withoutCover.cover_image;
    const slugs = ['amy/a-repo', 'bob/b-repo', 'cat/c-repo', 'dan/d-repo', 'eve/e-repo', 'fay/f-repo'];
    const repositories = slugs.map((slug) => repository(...slug.split('/')));
    // The repositories that sort first answer last, so the completion order
    // is the reverse of the store_slug order.
    const delayMs = (owner) => (slugs.length - slugs.findIndex((slug) => slug.startsWith(`${owner}/`))) * 3;
    const slowed =
      (fetcher) =>
      async ({ owner, ...rest }) => {
        await new Promise((resolve) => setTimeout(resolve, delayMs(owner)));
        return fetcher({ owner, ...rest });
      };
    const options = {
      repositories,
      fetchManifestFile: slowed(
        fakeManifestFetcher({
          'amy/a-repo': { status: 'ok', raw: JSON.stringify(withCover) },
          'bob/b-repo': { status: 'not_found' },
          'cat/c-repo': { status: 'ok', raw: JSON.stringify(withoutCover) },
          'dan/d-repo': { status: 'ok', raw: '{ invalid json' },
          'eve/e-repo': { status: 'ok', raw: JSON.stringify(withCover) },
          'fay/f-repo': { status: 'ok', raw: JSON.stringify(withoutCover) },
        }),
      ),
      checkDockerImage: fakeImageChecker(),
      fetchDocFile: slowed(fakeDocFetcher()),
      downloadCover: fakeCoverDownloader({
        [coverUrl]: { status: 'ok', data: makeFakeJpeg(COVER_WIDTH, COVER_HEIGHT) },
      }),
      storeBaseUrl: STORE_BASE_URL,
      now: NOW,
    };

    const sequential = await buildIndex({ ...options, concurrency: 1 });
    const concurrent = await buildIndex({ ...options, concurrency: slugs.length });

    expect(sequential.index.integrations.map((i) => i.store_slug)).to.deep.equal([
      'amy/a-repo',
      'cat/c-repo',
      'eve/e-repo',
      'fay/f-repo',
    ]);
    expect(concurrent).to.deep.equal(sequential);
  });

  describe('blocklist', () => {
    const blocklist = {
      repositories: {
        'evil-corp/gladys-philips-hue': {
          reason: 'Impersonates the official Philips Hue integration',
          reference: 'https://github.com/GladysAssistant/integration-store/issues/42',
          blocked_at: '2026-10-06',
        },
      },
      owners: {
        'another-evil': {
          reason: 'Keeps republishing malicious integrations',
          reference: 'https://github.com/GladysAssistant/integration-store/issues/43',
          blocked_at: '2026-10-06',
        },
      },
    };

    /**
     * Fetchers that fail the test if called: a blocked repository must never be fetched.
     * @returns {object} Fetchers.
     */
    function neverCalled() {
      const fail = async () => {
        throw new Error('a blocked repository must not be fetched');
      };
      return { fetchManifestFile: fail, fetchDocFile: fail, checkDockerImage: fail, downloadCover: fail };
    }

    it('should exclude a blocked repository before any fetch and publish the reason', async () => {
      const { index, rejected, coverFiles, docsFiles } = await buildIndex({
        repositories: [repository('Evil-Corp', 'gladys-philips-hue')],
        ...neverCalled(),
        storeBaseUrl: STORE_BASE_URL,
        now: NOW,
        blocklist,
      });
      expect(index.integrations).to.deep.equal([]);
      expect(rejected).to.deep.equal([
        {
          store_slug: 'Evil-Corp/gladys-philips-hue',
          level: 'error',
          reason:
            'blocklist: repository is blocked — Impersonates the official Philips Hue integration' +
            ' (see https://github.com/GladysAssistant/integration-store/issues/42)',
          checked_at: NOW,
        },
      ]);
      expect(coverFiles).to.deep.equal([]);
      expect(docsFiles).to.deep.equal([]);
    });

    it('should exclude every repository of a blocked owner, whatever its name', async () => {
      const { index, rejected } = await buildIndex({
        repositories: [repository('another-evil', 'brand-new-repo')],
        ...neverCalled(),
        storeBaseUrl: STORE_BASE_URL,
        now: NOW,
        blocklist,
      });
      expect(index.integrations).to.deep.equal([]);
      expect(rejected).to.have.lengthOf(1);
      expect(rejected[0].level).to.equal('error');
      expect(rejected[0].reason).to.equal(
        'blocklist: owner "another-evil" is blocked — Keeps republishing malicious integrations' +
          ' (see https://github.com/GladysAssistant/integration-store/issues/43)',
      );
    });

    it('should index the other repositories normally', async () => {
      const goodManifest = manifest();
      const { index, rejected } = await buildIndex({
        repositories: [repository('john', 'gladys-open-meteo-demo'), repository('evil-corp', 'gladys-philips-hue')],
        fetchManifestFile: fakeManifestFetcher({
          'john/gladys-open-meteo-demo': { status: 'ok', raw: JSON.stringify(goodManifest) },
        }),
        checkDockerImage: fakeImageChecker(),
        fetchDocFile: fakeDocFetcher(),
        downloadCover: fakeCoverDownloader(),
        storeBaseUrl: STORE_BASE_URL,
        now: NOW,
        blocklist,
      });
      expect(index.integrations.map((entry) => entry.store_slug)).to.deep.equal(['john/gladys-open-meteo-demo']);
      expect(rejected.map((entry) => entry.store_slug)).to.include('evil-corp/gladys-philips-hue');
    });
  });
});
