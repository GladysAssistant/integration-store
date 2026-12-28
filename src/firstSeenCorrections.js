import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const correctionsPath = fileURLToPath(new URL('../data/first-seen-corrections.json', import.meta.url));

/**
 * Load the first indexing dates restored by hand after an incident
 * (data/first-seen-corrections.json), keyed by store_slug. The indexer only
 * ever carries its own published dates over, so a date it overwrote by
 * mistake can only come back through this file.
 * @returns {object} Map of store_slug → ISO 8601 date.
 */
export function loadFirstSeenCorrections() {
  return JSON.parse(readFileSync(correctionsPath, 'utf8')).dates;
}

/**
 * Apply the corrections to the published first indexing dates. A correction
 * replaces a published date only when it is earlier: a first indexing date can
 * only have been overwritten by a later one, so the file can never push an
 * integration back up the "Newest first" sort, and applying it again changes
 * nothing. A slug with no published date is left alone: it is first indexed by
 * this crawl, or blocked and starting over (README § Moderation).
 * @param {object} publishedDates - Map of store_slug → published ISO 8601 date.
 * @param {object} corrections - Map of store_slug → restored ISO 8601 date.
 * @returns {object} The published dates, corrected.
 */
export function applyFirstSeenCorrections(publishedDates, corrections) {
  const corrected = Object.entries(corrections).filter(
    ([storeSlug, date]) =>
      Object.hasOwn(publishedDates, storeSlug) && Date.parse(date) < Date.parse(publishedDates[storeSlug]),
  );
  return { ...publishedDates, ...Object.fromEntries(corrected) };
}
