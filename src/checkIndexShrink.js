import { isBlocked } from './blocklist.js';
import { MAX_INDEX_SHRINK_RATIO } from './constants.js';

/**
 * Refuse to publish an index that lost more than MAX_INDEX_SHRINK_RATIO of the
 * previously published integrations: such a drop is far more likely an
 * incident (an incomplete GitHub search, an outage) than that many authors
 * leaving at once. The integrations removed by the blocklist do not count:
 * their removal is deliberate and must be published right away.
 * @param {object} options - Options.
 * @param {object} options.index - Index about to be published.
 * @param {object|null} options.previousIndex - Index published by the previous crawl, null when none exists yet.
 * @param {{repositories: object, owners: object}} options.blocklist - Loaded blocklist.
 * @returns {void}
 */
export function checkIndexShrink({ index, previousIndex, blocklist }) {
  const currentSlugs = new Set(index.integrations.map((entry) => entry.store_slug));
  const expected = (previousIndex?.integrations ?? []).filter((entry) => !isBlocked(entry.store_slug, blocklist));
  const lost = expected.filter((entry) => !currentSlugs.has(entry.store_slug)).length;
  if (lost > expected.length * MAX_INDEX_SHRINK_RATIO) {
    throw new Error(
      `${lost} of the ${expected.length} previously published integrations are missing from the new index: ` +
        'refusing to publish it. If this is expected, run the workflow manually with "allow_shrink".',
    );
  }
}
