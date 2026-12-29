import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { FIRST_SEEN_FILE_NAME, REQUEST_TIMEOUT_MS } from './constants.js';

const USER_AGENT = 'gladys-integration-store-indexer';

const restorePath = fileURLToPath(new URL('../data/first-seen-restore.json', import.meta.url));

/**
 * Download a JSON document published by the previous crawl. A 404 means it was
 * never published; any other failure aborts the run.
 * @param {object} options - Options.
 * @param {string} options.url - URL of the document.
 * @param {string} options.label - Name of the document, for the error messages.
 * @param {Function} options.isValid - Shape check of the parsed document.
 * @param {Function} options.fetchFn - fetch implementation.
 * @returns {Promise<*>} Parsed document, or null when none is published yet.
 */
async function fetchPublishedDocument({ url, label, isValid, fetchFn }) {
  const response = await fetchFn(url, {
    headers: { 'User-Agent': USER_AGENT },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (response.status === 404) {
    return null;
  }
  if (!response.ok) {
    throw new Error(`${label} download failed (HTTP ${response.status}): refusing to rebuild without it`);
  }
  let document;
  try {
    document = await response.json();
  } catch {
    throw new Error(`${label} is not valid JSON: refusing to rebuild without it`);
  }
  if (document === null || typeof document !== 'object' || !isValid(document)) {
    throw new Error(`${label} has an unexpected shape: refusing to rebuild without it`);
  }
  return document;
}

/**
 * Fetch the index published by the previous crawl, from the store's own
 * public URL. It carries the `first_seen_at` of every already-indexed
 * integration ("Newest first" sort, integration-catalog-categories.md §4):
 * the value must survive every rebuild, so a store that already published an
 * index refuses to rebuild without it — a transient failure here would
 * otherwise silently re-seed every date, reshuffling the catalog sort. A 404
 * is not a failure: it is the first crawl of a fresh store (or a local dry
 * run against a base URL that serves nothing), where there is genuinely
 * nothing to carry over.
 * @param {object} options - Options.
 * @param {string} options.storeBaseUrl - Public base URL of the published store, no trailing slash.
 * @param {Function} [options.fetchFn] - fetch implementation, injectable for tests.
 * @returns {Promise<object|null>} Previous index, or null when none is published yet.
 */
export async function fetchPreviousIndex({ storeBaseUrl, fetchFn = fetch }) {
  return fetchPublishedDocument({
    url: `${storeBaseUrl}/index.json`,
    label: 'previous index',
    isValid: (index) => Array.isArray(index.integrations),
    fetchFn,
  });
}

/**
 * Fetch the first-seen.json published by the previous crawl: the first
 * indexing date of every store_slug ever indexed, including the ones absent
 * from the previous index. Same failure policy as the index. A 404 is the
 * first crawl since the file exists: the dates then come from the index alone.
 * @param {object} options - Options.
 * @param {string} options.storeBaseUrl - Public base URL of the published store, no trailing slash.
 * @param {Function} [options.fetchFn] - fetch implementation, injectable for tests.
 * @returns {Promise<object>} Map of store_slug → ISO 8601 date, empty when none is published yet.
 */
export async function fetchPreviousFirstSeen({ storeBaseUrl, fetchFn = fetch }) {
  const firstSeen = await fetchPublishedDocument({
    url: `${storeBaseUrl}/${FIRST_SEEN_FILE_NAME}`,
    label: 'previous first-seen dates',
    isValid: (dates) => !Array.isArray(dates) && Object.values(dates).every((date) => typeof date === 'string'),
    fetchFn,
  });
  return firstSeen ?? {};
}

/**
 * Load the first indexing dates to restore (data/first-seen-restore.json).
 * @returns {object} Map of store_slug → ISO 8601 date.
 */
export function loadFirstSeenRestore() {
  return JSON.parse(readFileSync(restorePath, 'utf8')).dates;
}

/**
 * Put back the first indexing dates an incident overwrote. A date is only ever
 * moved earlier, and a slug without a published date is left alone (a blocked
 * integration starts over): applying the same file again changes nothing.
 * @param {object} firstSeen - Published dates by store_slug.
 * @param {object} restoredDates - Dates to restore by store_slug.
 * @returns {object} Map of store_slug → ISO 8601 date.
 */
export function restoreFirstSeen(firstSeen, restoredDates) {
  return Object.fromEntries(
    Object.entries(firstSeen).map(([storeSlug, date]) => {
      const restored = restoredDates[storeSlug];
      return [storeSlug, Date.parse(restored) < Date.parse(date) ? restored : date];
    }),
  );
}
