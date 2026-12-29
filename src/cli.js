import { loadBlocklist } from './blocklist.js';
import { buildIndex } from './buildIndex.js';
import { loadCategoryAdditions, loadCategoryFallback } from './categories.js';
import { loadCountryFallback } from './countries.js';
import { checkDockerImage } from './checkDockerImage.js';
import { checkIndexShrink } from './checkIndexShrink.js';
import { DEFAULT_OUTPUT_DIR, DEFAULT_STORE_BASE_URL, REJECTION_LEVELS, STORE_TOPIC } from './constants.js';
import { loadFirstSeenCorrections } from './firstSeenCorrections.js';
import { downloadCover, fetchDocFile, fetchManifestFile, searchRepositoriesByTopic } from './github.js';
import { fetchPreviousFirstSeen, fetchPreviousIndex } from './previousIndex.js';
import { createR2Client, createR2ListObjects, createR2PutObject, uploadDirectory } from './uploadToR2.js';
import { writeOutput } from './writeOutput.js';

const topic = process.env.STORE_TOPIC || STORE_TOPIC;
const storeBaseUrl = (process.env.STORE_BASE_URL || DEFAULT_STORE_BASE_URL).replace(/\/$/, '');
const outputDir = process.env.OUTPUT_DIR || DEFAULT_OUTPUT_DIR;
const token = process.env.GITHUB_TOKEN;

const repositories = await searchRepositoriesByTopic({ topic, token });
console.log(`Found ${repositories.length} public repositories tagged "${topic}".`);

// The previous index carries the first_seen_at of every already-indexed
// integration: fetched before rebuilding so the dates survive every crawl
// ("Newest first" sort). null on the very first crawl of a fresh store.
const previousIndex = await fetchPreviousIndex({ storeBaseUrl });
console.log(
  previousIndex === null
    ? 'No previous index published: every integration is first seen by this crawl.'
    : `Previous index fetched (${previousIndex.integrations.length} entries): first_seen_at carried over.`,
);

// The dates of the integrations the previous index lacks (gone, maybe back).
const previousFirstSeen = await fetchPreviousFirstSeen({ storeBaseUrl });
const blocklist = loadBlocklist();

const { index, firstSeen, rejected, coverFiles, docsFiles } = await buildIndex({
  repositories,
  fetchManifestFile,
  fetchDocFile,
  checkDockerImage,
  downloadCover,
  storeBaseUrl,
  now: new Date().toISOString(),
  categoryFallback: loadCategoryFallback(),
  categoryAdditions: loadCategoryAdditions(),
  countryFallback: loadCountryFallback(),
  previousIndex,
  previousFirstSeen,
  firstSeenCorrections: loadFirstSeenCorrections(),
  blocklist,
});

await writeOutput({ outputDir, index, firstSeen, rejected, coverFiles, docsFiles });

const errorCount = rejected.filter((entry) => entry.level === REJECTION_LEVELS.ERROR).length;
const warningCount = rejected.length - errorCount;
console.log(
  `Indexed ${index.integrations.length} integrations (${warningCount} warnings), rejected ${errorCount}, in ${outputDir}/.`,
);
for (const entry of rejected) {
  console.log(`  [${entry.level}] ${entry.store_slug}: ${entry.reason}`);
}

// Publish the built directory to a Cloudflare R2 bucket (S3-compatible API)
// when configured. Without R2_BUCKET the run is a local build only (useful for
// tests and dry runs).
const bucket = process.env.R2_BUCKET;
if (bucket) {
  if (process.env.ALLOW_SHRINK !== 'true') {
    checkIndexShrink({ index, previousIndex, blocklist });
  }
  const client = createR2Client({
    accountId: process.env.R2_ACCOUNT_ID,
    accessKeyId: process.env.R2_ACCESS_KEY_ID,
    secretAccessKey: process.env.R2_SECRET_ACCESS_KEY,
    endpoint: process.env.R2_ENDPOINT,
  });
  const putObject = createR2PutObject({ client, bucket });
  const listObjects = createR2ListObjects({ client, bucket });
  const { uploaded, skipped } = await uploadDirectory({ dir: outputDir, putObject, listObjects });
  console.log(
    `Published ${outputDir}/ to R2 bucket "${bucket}" (${uploaded.length} uploaded, ${skipped.length} unchanged; public URL: ${storeBaseUrl}).`,
  );
} else {
  console.log('R2_BUCKET not set: skipping upload (local build only).');
}
