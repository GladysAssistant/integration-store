import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const correctionsPath = fileURLToPath(new URL('../data/first-seen-corrections.json', import.meta.url));

/**
 * Load the first indexing dates restored by hand after an incident
 * (data/first-seen-corrections.json). The indexer only ever carries its own
 * published dates over, so a date it overwrote by mistake can only come back
 * through this file.
 * @returns {{published: string, dates: object}[]} Corrections: the date stamped by mistake, and the dates to restore by store_slug.
 */
export function loadFirstSeenCorrections() {
  return JSON.parse(readFileSync(correctionsPath, 'utf8')).corrections;
}

/**
 * Apply the corrections to the published first indexing dates. A slug gets its
 * date back only while its published date is exactly the one the incident
 * stamped by mistake. Once restored it no longer matches, so applying a
 * correction again changes nothing, and neither does it touch a date stamped
 * since: a blocked integration that is unblocked starts over and keeps its new
 * date (README § Moderation).
 * @param {object} publishedDates - Map of store_slug → published ISO 8601 date.
 * @param {{published: string, dates: object}[]} corrections - Corrections to apply.
 * @returns {object} The published dates, corrected.
 */
export function applyFirstSeenCorrections(publishedDates, corrections) {
  const restored = corrections.flatMap(({ published, dates }) =>
    Object.entries(dates).filter(([storeSlug]) => publishedDates[storeSlug] === published),
  );
  return { ...publishedDates, ...Object.fromEntries(restored) };
}
