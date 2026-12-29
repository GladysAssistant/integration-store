import { EMPTY_BLOCKLIST, blocklistRejectionReason, findBlocklistEntry, isBlocked } from './blocklist.js';
import { resolveCategories } from './categories.js';
import { resolveCountries } from './countries.js';
import {
  DOCS_LANGUAGES,
  DOCS_OPTIONAL_LANGUAGES,
  DOCS_MIN_CHARS,
  INDEX_CONCURRENCY,
  INDEX_FORMAT,
  INTEGRATIONS_DIR_NAME,
  MANIFEST_FILE_NAME,
  PLACEHOLDER_COVER_FILE_NAME,
  REJECTION_LEVELS,
  docsFilePath,
  integrationEntryFileName,
} from './constants.js';
import { applyFirstSeenCorrections } from './firstSeenCorrections.js';
import { mapWithConcurrency } from './mapWithConcurrency.js';
import { validateCover } from './validateCover.js';
import { validateManifest } from './validateManifest.js';

/**
 * File name of a re-hosted cover, e.g. "john--gladys-open-meteo-demo.jpg".
 * @param {object} repository - Repository entry.
 * @param {'jpg'|'png'} type - Detected image type.
 * @returns {string} File name.
 */
function coverFileName(repository, type) {
  return `${repository.owner}--${repository.repo}.${type}`;
}

/**
 * Fetch and parse the manifest of a repository.
 * @param {object} repository - Repository entry.
 * @param {Function} fetchManifestFile - Injected fetcher.
 * @returns {Promise<{manifest: object}|{rejectionReason: string, unavailable?: boolean}>} Parsed manifest, or rejection reason (`unavailable` when it is a transient failure, not a verdict).
 */
async function resolveManifest(repository, fetchManifestFile) {
  const result = await fetchManifestFile({
    owner: repository.owner,
    repo: repository.repo,
    defaultBranch: repository.defaultBranch,
  });
  if (result.status === 'not_found') {
    return { rejectionReason: `${MANIFEST_FILE_NAME}: file not found at the root of the default branch` };
  }
  if (result.status === 'error' || result.status === 'unavailable') {
    return {
      rejectionReason: `${MANIFEST_FILE_NAME}: ${result.reason}`,
      unavailable: result.status === 'unavailable',
    };
  }
  try {
    return { manifest: JSON.parse(result.raw) };
  } catch {
    return { rejectionReason: `${MANIFEST_FILE_NAME}: invalid JSON` };
  }
}

/**
 * Fetch and validate the user documentation (B.9): the mandatory files
 * (docs/en.md and docs/fr.md) must exist and hold at least DOCS_MIN_CHARS
 * characters, otherwise the integration is rejected; the optional ones (the
 * other languages of the Gladys UI) are indexed when present and sound,
 * skipped with a warning when present but too small or undownloadable, and
 * silently absent otherwise. Valid files are re-hosted next to the covers,
 * and the index references the re-hosted URLs (C.6), one per language found.
 * An optional file that is transiently unavailable keeps the URL of the
 * previous index: its re-hosted copy is still in the bucket.
 * @param {object} repository - Repository entry.
 * @param {Function} fetchDocFile - Injected doc fetcher.
 * @param {string} storeBaseUrl - Public base URL of the published store.
 * @param {object|undefined} previousEntry - Entry of the repository in the previous index, if any.
 * @returns {Promise<{docs: object, docsFiles: {fileName: string, data: Buffer}[], warnings: string[]}|{rejectionReason: string, unavailable: boolean}>} Re-hosted URLs, files and warnings, or rejection reason (`unavailable` when it is a transient failure, not a verdict).
 */
async function resolveDocs(repository, fetchDocFile, storeBaseUrl, previousEntry) {
  const docs = {};
  const docsFiles = [];
  const warnings = [];
  const languages = [
    ...DOCS_LANGUAGES.map((lang) => ({ lang, mandatory: true })),
    ...DOCS_OPTIONAL_LANGUAGES.map((lang) => ({ lang, mandatory: false })),
  ];
  for (const { lang, mandatory } of languages) {
    const path = docsFilePath(lang);
    const result = await fetchDocFile({
      owner: repository.owner,
      repo: repository.repo,
      defaultBranch: repository.defaultBranch,
      lang,
    });
    let problem = null;
    if (result.status === 'not_found') {
      if (!mandatory) {
        continue;
      }
      problem = 'file not found — user documentation is mandatory';
    } else if (result.status === 'error' || result.status === 'unavailable') {
      problem = result.reason;
    } else if (result.raw.trim().length < DOCS_MIN_CHARS) {
      problem = `must hold at least ${DOCS_MIN_CHARS} characters of user documentation`;
    }
    if (problem !== null) {
      if (mandatory) {
        return { rejectionReason: `${path}: ${problem}`, unavailable: result.status === 'unavailable' };
      }
      const previousUrl = previousEntry?.docs?.[lang];
      if (result.status === 'unavailable' && previousUrl !== undefined) {
        docs[lang] = previousUrl;
        warnings.push(`${path}: ${problem} — previously published version kept`);
        continue;
      }
      warnings.push(`${path}: ${problem} — indexed without the ${lang} documentation`);
      continue;
    }
    const fileName = `${repository.owner}--${repository.repo}/${lang}.md`;
    docs[lang] = `${storeBaseUrl}/docs/${fileName}`;
    docsFiles.push({ fileName, data: Buffer.from(result.raw, 'utf8') });
  }
  return { docs, docsFiles, warnings };
}

/**
 * Download, validate and prepare the re-hosting of a cover. A missing or
 * invalid cover never rejects the integration: it gets the placeholder and a
 * warning is published in rejected.json (C.1). A cover that is transiently
 * unavailable keeps the one of the previous index, still in the bucket.
 * @param {object} repository - Repository entry.
 * @param {object} manifest - Validated manifest.
 * @param {Function} downloadCover - Injected downloader.
 * @param {string} storeBaseUrl - Public base URL of the published store.
 * @param {object|undefined} previousEntry - Entry of the repository in the previous index, if any.
 * @returns {Promise<{coverUrl: string, coverFile: {fileName: string, data: Buffer}|null, warning: string|null}>} Result.
 */
async function resolveCover(repository, manifest, downloadCover, storeBaseUrl, previousEntry) {
  const placeholder = {
    coverUrl: `${storeBaseUrl}/covers/${PLACEHOLDER_COVER_FILE_NAME}`,
    coverFile: null,
  };
  if (manifest.cover_image === undefined) {
    return { ...placeholder, warning: 'cover_image: missing — placeholder used' };
  }
  const downloaded = await downloadCover({ url: manifest.cover_image });
  const previousCoverUrl = previousEntry?.cover_url ?? placeholder.coverUrl;
  if (downloaded.status === 'unavailable' && previousCoverUrl !== placeholder.coverUrl) {
    return {
      coverUrl: previousCoverUrl,
      coverFile: null,
      warning: `cover_image: ${downloaded.reason} — previously published cover kept`,
    };
  }
  if (downloaded.status !== 'ok') {
    return { ...placeholder, warning: `cover_image: ${downloaded.reason} — placeholder used` };
  }
  const validation = validateCover(downloaded.data);
  if (!validation.ok) {
    return { ...placeholder, warning: `cover_image: ${validation.reason} — placeholder used` };
  }
  const fileName = coverFileName(repository, validation.type);
  return {
    coverUrl: `${storeBaseUrl}/covers/${fileName}`,
    coverFile: { fileName, data: downloaded.data },
    warning: null,
  };
}

/**
 * First indexing date of a store_slug ("Newest first" sort,
 * integration-catalog-categories.md §4): carried over from the previous
 * crawls, never recomputed. A slug they do not know is first indexed by this
 * very crawl (its date is `now`); a slug the previous index knows without a
 * `first_seen_at` predates the persistence of the field, and is backfilled
 * once from the repository creation date — always present in the GitHub
 * search payload, which is why the spec's next fallback (the first commit
 * date) is never needed — else from the previous index's own `generated_at`
 * (the closest known "it was already indexed by then" instant). Deliberately
 * never `github.pushed_at`: a documentation commit would reshuffle the sort.
 * @param {object} repository - Repository entry.
 * @param {object|null} previousIndex - Index published by the previous crawl.
 * @param {Map<string, object>} previousEntries - Previous index entries by store_slug.
 * @param {object} firstSeenDates - Known first indexing dates by store_slug.
 * @param {string} now - ISO 8601 timestamp of the crawl.
 * @returns {string} ISO 8601 first indexing date.
 */
function resolveFirstSeenAt(repository, previousIndex, previousEntries, firstSeenDates, now) {
  const knownDate = firstSeenDates[repository.storeSlug];
  if (knownDate !== undefined) {
    return knownDate;
  }
  if (!previousEntries.has(repository.storeSlug)) {
    return now;
  }
  return repository.createdAt ?? previousIndex.generated_at ?? now;
}

/**
 * First indexing dates known before this crawl: the published first-seen.json,
 * completed by the previous index for the slugs it lacks (the first crawl
 * after the file was introduced, or a file that failed to upload), then
 * corrected by the dates restored by hand (data/first-seen-corrections.json).
 * @param {object|null} previousIndex - Index published by the previous crawl.
 * @param {object} previousFirstSeen - first-seen.json published by the previous crawl.
 * @param {{published: string, dates: object}[]} firstSeenCorrections - Dates to restore, by date stamped by mistake.
 * @returns {object} Map of store_slug → ISO 8601 date.
 */
function mergeFirstSeenDates(previousIndex, previousFirstSeen, firstSeenCorrections) {
  const indexDates = (previousIndex?.integrations ?? [])
    .filter((entry) => typeof entry.first_seen_at === 'string')
    .map((entry) => [entry.store_slug, entry.first_seen_at]);
  return applyFirstSeenCorrections({ ...Object.fromEntries(indexDates), ...previousFirstSeen }, firstSeenCorrections);
}

/**
 * first-seen.json content: every date known before this crawl plus the ones
 * it stamped, sorted by store_slug. A slug that left the index stays in it, so
 * an integration that comes back keeps its date — except a blocked one, which
 * starts over if it is ever unblocked (README § Moderation).
 * @param {object} firstSeenDates - Dates known before this crawl.
 * @param {object[]} integrations - Entries of the new index.
 * @param {{repositories: object, owners: object}} blocklist - Loaded blocklist.
 * @returns {object} Map of store_slug → ISO 8601 date.
 */
function buildFirstSeen(firstSeenDates, integrations, blocklist) {
  const newDates = integrations.map((entry) => [entry.store_slug, entry.first_seen_at]);
  return Object.fromEntries(
    Object.entries({ ...firstSeenDates, ...Object.fromEntries(newDates) })
      .filter(([storeSlug]) => !isBlocked(storeSlug, blocklist))
      .sort(([a], [b]) => a.localeCompare(b)),
  );
}

/**
 * Index one repository: skip it when blocked, fetch its manifest, validate it
 * (schema + code rules), check the mandatory user documentation
 * (docs/en.md + docs/fr.md, re-hosted, plus the optional languages when
 * present), check that the Docker images (main and sub-containers) actually
 * exist on their registry, validate and re-host the cover, and resolve the
 * catalog fields of its entry. When GitHub cannot serve its mandatory files
 * (transient failure, not a verdict), the entry of the previous index is kept
 * as is instead of evicting it. It touches no shared state, so buildIndex can
 * index many repositories concurrently and merge them in store_slug order.
 * @param {object} repository - Repository entry.
 * @param {object} context - The buildIndex options, defaults applied, plus `previousEntries` (previous index entries by store_slug).
 * @returns {Promise<{rejected: object[], integration: object|null, coverFile: {fileName: string, data: Buffer}|null, docsFiles: {fileName: string, data: Buffer}[]}>} The rejected.json entries of the repository, and its index entry and files to publish (null and empty when it is not indexed).
 */
async function indexRepository(
  repository,
  {
    fetchManifestFile,
    fetchDocFile,
    checkDockerImage,
    downloadCover,
    storeBaseUrl,
    now,
    categoryFallback,
    categoryAdditions,
    countryFallback,
    previousIndex,
    previousEntries,
    firstSeenDates,
    blocklist,
  },
) {
  const rejected = [];
  const excluded = () => ({ rejected, integration: null, coverFile: null, docsFiles: [] });
  const reject = (level, reason) => {
    rejected.push({ store_slug: repository.storeSlug, level, reason, checked_at: now });
  };

  // Blocklist (README § Moderation): a blocked repository is skipped before
  // any fetch — nothing of it (manifest, docs, cover, registry) is read,
  // let alone re-hosted — and the exclusion is published, auditable, in
  // rejected.json.
  const blocked = findBlocklistEntry({ storeSlug: repository.storeSlug, owner: repository.owner, blocklist });
  if (blocked !== null) {
    reject(REJECTION_LEVELS.ERROR, blocklistRejectionReason(blocked));
    return excluded();
  }

  const previousEntry = previousEntries.get(repository.storeSlug);
  const firstSeenAt = resolveFirstSeenAt(repository, previousIndex, previousEntries, firstSeenDates, now);
  const rejectOrKeepPrevious = (reason, unavailable) => {
    if (!unavailable || previousEntry === undefined) {
      reject(REJECTION_LEVELS.ERROR, reason);
      return excluded();
    }
    reject(REJECTION_LEVELS.WARNING, `${reason} — previously published entry kept`);
    return { ...excluded(), integration: { ...previousEntry, first_seen_at: firstSeenAt } };
  };

  const {
    manifest,
    rejectionReason,
    unavailable: manifestUnavailable,
  } = await resolveManifest(repository, fetchManifestFile);
  if (rejectionReason !== undefined) {
    return rejectOrKeepPrevious(rejectionReason, manifestUnavailable);
  }

  const validation = validateManifest(manifest);
  if (!validation.valid) {
    reject(REJECTION_LEVELS.ERROR, validation.errors.join('; '));
    return excluded();
  }

  // Mandatory user documentation (B.9): absent or too small → rejection;
  // an optional language that is present but unsound → warning. The fine
  // structure of the files (template sections) stays conventional.
  const {
    docs,
    docsFiles,
    warnings: docsWarnings,
    rejectionReason: docsRejectionReason,
    unavailable: docsUnavailable,
  } = await resolveDocs(repository, fetchDocFile, storeBaseUrl, previousEntry);
  if (docsRejectionReason !== undefined) {
    return rejectOrKeepPrevious(docsRejectionReason, docsUnavailable);
  }
  docsWarnings.forEach((docsWarning) => reject(REJECTION_LEVELS.WARNING, docsWarning));

  // A definitive registry verdict (image missing, not anonymously pullable)
  // rejects the integration: a catalog entry must have an image at the end —
  // the sub-container images follow the exact same rule. A transient registry
  // failure must not evict an integration that may already be published: it
  // is indexed with a warning instead.
  const imageReferences = [
    { path: 'docker_image', reference: manifest.docker_image },
    ...(manifest.containers ?? []).map((container, i) => ({
      path: `containers.${i}.docker_image`,
      reference: container.docker_image,
    })),
  ];
  let missingImage = false;
  for (const { path, reference } of imageReferences) {
    const imageCheck = await checkDockerImage({ reference });
    if (imageCheck.status === 'error') {
      reject(REJECTION_LEVELS.ERROR, `${path}: ${imageCheck.reason}`);
      missingImage = true;
      break;
    }
    if (imageCheck.status === 'unverified') {
      reject(REJECTION_LEVELS.WARNING, `${path}: ${imageCheck.reason} — indexed without image verification`);
    }
  }
  if (missingImage) {
    return excluded();
  }

  const { coverUrl, coverFile, warning } = await resolveCover(
    repository,
    manifest,
    downloadCover,
    storeBaseUrl,
    previousEntry,
  );
  if (warning !== null) {
    reject(REJECTION_LEVELS.WARNING, warning);
  }

  // Browse categories, resolved at the index level so the whole catalog is
  // categorized without waiting for authors to republish: manifest value
  // (filtered against the vocabulary), else fallback mapping, else
  // uncategorized — each degradation surfaced as an author-facing warning.
  // The manifest itself is published verbatim (unknown keys kept): each
  // Gladys core re-filters against the vocabulary it knows at install time.
  const { categories, warnings: categoryWarnings } = resolveCategories({
    manifest,
    storeSlug: repository.storeSlug,
    categoryFallback,
    categoryAdditions,
  });
  categoryWarnings.forEach((categoryWarning) => reject(REJECTION_LEVELS.WARNING, categoryWarning));

  // Countries the integration is usable in, resolved at the index level
  // like the categories (manifest, else fallback mapping, else worldwide):
  // the country filter of the Gladys catalog reads this field.
  const countries = resolveCountries({ manifest, storeSlug: repository.storeSlug, countryFallback });

  // `entry_url` points at the per-integration copy of this very entry
  // (written by writeOutput): what a consumer of index-lite.json downloads
  // at install time to get the full manifest, instead of the whole index.
  const integration = {
    store_slug: repository.storeSlug,
    repo_url: repository.repoUrl,
    entry_url: `${storeBaseUrl}/${INTEGRATIONS_DIR_NAME}/${integrationEntryFileName(repository.storeSlug)}`,
    manifest,
    cover_url: coverUrl,
    docs,
    github: {
      stars: repository.stars,
      pushed_at: repository.pushedAt,
      owner_avatar_url: repository.ownerAvatarUrl,
    },
    categories,
    countries,
    first_seen_at: firstSeenAt,
  };

  return { rejected, integration, coverFile, docsFiles };
}

/**
 * Build the store index from the repositories tagged with the store topic:
 * index each of them (indexRepository) and produce the deterministic
 * index.json / rejected.json contents (C.6) plus the cover and documentation
 * files to publish. Nearly all the time of a crawl is network latency
 * (raw.githubusercontent, registries, cover hosts), so the repositories are
 * indexed `concurrency` at a time instead of one request after the other,
 * then merged in store_slug order: the output never depends on which request
 * answers first.
 * @param {object} options - Options.
 * @param {object[]} options.repositories - Output of searchRepositoriesByTopic.
 * @param {Function} options.fetchManifestFile - Manifest fetcher (injectable for tests).
 * @param {Function} options.fetchDocFile - Documentation fetcher (injectable for tests).
 * @param {Function} options.checkDockerImage - Docker image existence checker (injectable for tests).
 * @param {Function} options.downloadCover - Cover downloader (injectable for tests).
 * @param {string} options.storeBaseUrl - Public base URL of the published store, no trailing slash.
 * @param {string} options.now - ISO 8601 timestamp of the crawl (injected: keeps the output deterministic).
 * @param {object} options.categoryFallback - Map of store_slug → fallback categories (data/category-fallback.json).
 * @param {object} [options.categoryAdditions] - Map of store_slug → categories appended to the resolved ones (data/category-fallback.json).
 * @param {object} [options.countryFallback] - Map of store_slug → fallback countries (data/country-fallback.json).
 * @param {object|null} options.previousIndex - Index published by the previous crawl (first_seen_at continuity), null when none exists yet.
 * @param {object} [options.previousFirstSeen] - first-seen.json published by the previous crawl (store_slug → date).
 * @param {{published: string, dates: object}[]} [options.firstSeenCorrections] - Dates restored by hand after an incident (data/first-seen-corrections.json).
 * @param {{repositories: object, owners: object}} [options.blocklist] - Blocked repositories and owners (data/blocklist.json).
 * @param {number} [options.concurrency] - Number of repositories indexed at the same time.
 * @returns {Promise<{index: object, firstSeen: object, rejected: object[], coverFiles: {fileName: string, data: Buffer}[], docsFiles: {fileName: string, data: Buffer}[]}>} Build result.
 */
export async function buildIndex({
  repositories,
  fetchManifestFile,
  fetchDocFile,
  checkDockerImage,
  downloadCover,
  storeBaseUrl,
  now,
  categoryFallback = {},
  categoryAdditions = {},
  countryFallback = {},
  previousIndex = null,
  previousFirstSeen = {},
  firstSeenCorrections = [],
  blocklist = EMPTY_BLOCKLIST,
  concurrency = INDEX_CONCURRENCY,
}) {
  const firstSeenDates = mergeFirstSeenDates(previousIndex, previousFirstSeen, firstSeenCorrections);
  const context = {
    fetchManifestFile,
    fetchDocFile,
    checkDockerImage,
    downloadCover,
    storeBaseUrl,
    now,
    categoryFallback,
    categoryAdditions,
    countryFallback,
    previousIndex,
    previousEntries: new Map((previousIndex?.integrations ?? []).map((entry) => [entry.store_slug, entry])),
    firstSeenDates,
    blocklist,
  };
  const sortedRepositories = [...repositories].sort((a, b) => a.storeSlug.localeCompare(b.storeSlug));
  const results = await mapWithConcurrency(sortedRepositories, concurrency, (repository) =>
    indexRepository(repository, context),
  );
  const integrations = results.flatMap((result) => (result.integration === null ? [] : [result.integration]));

  return {
    index: {
      index_format: INDEX_FORMAT,
      generated_at: now,
      integrations,
    },
    firstSeen: buildFirstSeen(firstSeenDates, integrations, blocklist),
    rejected: results.flatMap((result) => result.rejected),
    coverFiles: results.flatMap((result) => (result.coverFile === null ? [] : [result.coverFile])),
    docsFiles: results.flatMap((result) => result.docsFiles),
  };
}
