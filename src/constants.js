export const SUPPORTED_MANIFEST_VERSION = 1;
export const INDEX_FORMAT = 1;

export const STORE_TOPIC = 'gladys-assistant-integration';
export const MANIFEST_FILE_NAME = 'gladys-assistant-integration.json';

export const DEFAULT_STORE_BASE_URL = 'https://gladysassistant.github.io/integration-store';
export const DEFAULT_OUTPUT_DIR = 'dist';

// Cover contract (C.1): JPEG or PNG, exactly 800x534 (the single format of internal
// integration covers, 3:2 ratio), 150 KB max.
export const COVER_WIDTH = 800;
export const COVER_HEIGHT = 534;
export const COVER_MAX_BYTES = 150 * 1024;
// Hard cap when downloading a cover: past this point we stop reading the body,
// the exact size does not matter anymore (it is already way above COVER_MAX_BYTES).
export const COVER_DOWNLOAD_CAP_BYTES = 1024 * 1024;

export const PLACEHOLDER_COVER_FILE_NAME = 'placeholder.png';

// A manifest is a small JSON file; anything bigger than this is not a manifest.
export const MANIFEST_MAX_BYTES = 100 * 1024;

// Mandatory user documentation (B.9): docs/<lang>.md for both project languages,
// at the root of the integration repository. Both files must exist and hold at
// least DOCS_MIN_CHARS characters, otherwise the integration is rejected; they
// are re-hosted next to the covers and referenced by the index (`docs` URLs).
export const DOCS_LANGUAGES = ['en', 'fr'];
// Optional user documentation: the other languages of the Gladys UI. A
// docs/<lang>.md present in the repository is re-hosted and referenced by the
// index exactly like the mandatory ones (Gladys serves the user's language
// when the index carries it, English otherwise); an absent file is simply not
// indexed, a present but too small or undownloadable one is skipped with a
// warning — never a rejection.
export const DOCS_OPTIONAL_LANGUAGES = ['de', 'es'];
export const DOCS_MIN_CHARS = 300;
// A documentation file is markdown text (images stay in the repo and are
// linked, not embedded); anything bigger than this is not a doc page.
export const DOCS_MAX_BYTES = 200 * 1024;

/**
 * Repository path of a documentation file, e.g. "docs/en.md".
 * @param {string} lang - Language code.
 * @returns {string} Path relative to the repository root.
 */
export function docsFilePath(lang) {
  return `docs/${lang}.md`;
}

// Per-integration entry files: every indexed integration is also published on
// its own, as integrations/<owner>--<repo>.json, holding exactly its entry of
// index.json (full manifest included). A consumer that lists the catalog from
// index-lite.json can then install an integration by downloading its single
// entry (a few dozen KB) instead of the whole index.json (every manifest of
// the store), through the `entry_url` each index entry carries.
export const INTEGRATIONS_DIR_NAME = 'integrations';

// First indexing date of every store_slug ever indexed. Published on its own
// so that it survives an integration leaving the index and coming back.
export const FIRST_SEEN_FILE_NAME = 'first-seen.json';

// Largest share of the previously published integrations a crawl may lose and
// still be published (see checkIndexShrink).
export const MAX_INDEX_SHRINK_RATIO = 0.1;

/**
 * File name of the per-integration entry file, relative to INTEGRATIONS_DIR_NAME,
 * e.g. "john--gladys-open-meteo-demo.json" — the same <owner>--<repo> stem as
 * the covers and the docs.
 * @param {string} storeSlug - "owner/repo".
 * @returns {string} File name.
 */
export function integrationEntryFileName(storeSlug) {
  return `${storeSlug.replace('/', '--')}.json`;
}

// Controlled vocabulary of the catalog browse categories
// (integration-catalog-categories.md §3). The manifest schema deliberately
// carries no enum: the schema rejects the shape only, and this list filters
// as a second stage — unknown keys are dropped with a warning, never a
// rejection, so a manifest published with a newer vocabulary than a running
// Gladys instance still installs. Adding a key here follows the governance
// rules of the spec (≥3 concrete candidate integrations, same-diff update of
// the core enum and of the spec).
export const INTEGRATION_CATALOG_CATEGORIES = [
  'climate',
  'lighting',
  'energy',
  'security',
  'multimedia',
  'appliances',
  'environment',
  'protocols',
  'network',
  'notifications',
  'assistants',
  'services',
  // added when the store passed 750 integrations (integration-catalog-
  // categories.md §3, forum topic 11228): four flat shelves carved out of the
  // ones that had outgrown the screen
  'transport',
  'vehicles',
  'servers',
  'leisure',
];

// Older Gladys releases validate manifests with a strict field allowlist and
// reject any unknown top-level field — or unknown `type` value — at
// install/update time. A manifest declaring one of the fields below must
// therefore require at least the first release whose validator accepts it,
// which turns a cryptic install failure on old instances into the standard
// "requires Gladys ≥ X" catalog filter (integration-catalog-categories.md
// §6.2, generalized to every later addition of the manifest contract).
export const MANIFEST_FIELD_MIN_GLADYS_VERSION = {
  categories: '4.86.0',
  // search-only keywords and countries of the catalog (integration-catalog-
  // categories.md §4 and §6.2): the first release whose validator accepts them
  keywords: '5.3.0',
  countries: '5.3.0',
  // capability fields: dashboard widgets (capabilities/dashboard-widgets.md)
  // and scene triggers / actions (capabilities/scene-triggers-and-actions.md)
  widgets: '5.1.0',
  scene_triggers: '5.1.0',
  scene_actions: '5.1.0',
  // per-user account form of the calendar type (capabilities/calendar-type.md)
  account_schema: '5.2.0',
  // energy contracts capability (capabilities/energy-contracts.md)
  energy_contracts: '5.2.0',
  // music players capability (capabilities/music.md §4.1): the on-demand
  // operations of a player integration
  music: '5.3.0',
};
// Same gate for the `type` values added after the first release: an older
// core rejects an unknown type with "must be one of device, communication…".
export const MANIFEST_TYPE_MIN_GLADYS_VERSION = {
  // capabilities/provider-type.md: an integration made only of capabilities
  provider: '5.1.0',
  // capabilities/calendar-type.md: calendar providers pushing into the core
  // calendar store
  calendar: '5.2.0',
  // capabilities/ai-type.md: AI providers answering the OpenAI-compatible
  // chat completion requests of the core
  ai: '5.3.0',
  // capabilities/tts-type.md: text-to-speech providers, the voice of the
  // instance
  tts: '5.3.0',
};
// Same gate for the dynamic `source` values of a select / multi_select field
// (C.1), whatever the form declaring the field: an older core rejects a source
// it does not know with "must be one of devices".
export const CONFIG_FIELD_SOURCE_MIN_GLADYS_VERSION = {
  // the houses of Gladys, by selector
  houses: '5.2.0',
};
// Same gate for the keys of a form field added after the first release, in
// any form: an older core rejects an unknown field key with "unknown field".
export const CONFIG_FIELD_KEY_MIN_GLADYS_VERSION = {
  // display condition on an earlier field of the same form (C.1, the
  // `visible_if` paragraph of contracts/manifest.md)
  visible_if: '5.4.0',
};

// The capability fields (capabilities/provider-type.md): contracts the core
// does not consume through a dedicated interface, declarable by every type on
// top of its primary contract. A `provider` integration — no device surface,
// no core-consumed interface — must declare at least one of them (the rule
// lives in the schema, its explicit error message in validateManifest). The
// `music` capability field is deliberately absent: it only exists on device
// integrations (a player is a device), so it never makes a provider.
export const CAPABILITY_MANIFEST_FIELDS = ['widgets', 'scene_triggers', 'scene_actions', 'energy_contracts'];

// Timeout of every outbound HTTP request: a slow host must fail fast, not
// hang the whole indexing run.
export const REQUEST_TIMEOUT_MS = 30 * 1000;
// Delays before each new attempt of a download that failed transiently (5xx,
// 429, network error). Short on purpose: they absorb a blip, while a longer
// outage is handled by keeping the previously published entry (buildIndex) —
// waiting it out on thousands of files would stretch the crawl for hours.
export const DOWNLOAD_RETRY_DELAYS_MS = [1000, 3000];

// Number of repositories indexed at the same time. A crawl is almost only
// network latency, so a handful of repositories in flight divides its
// duration accordingly, while staying a polite load for raw.githubusercontent
// and the registries (each repository is still a few sequential requests).
export const INDEX_CONCURRENCY = 8;
// Number of objects uploaded to the bucket at the same time: below the
// 50 sockets the S3 client keeps alive per host.
export const UPLOAD_CONCURRENCY = 16;

export const REJECTION_LEVELS = {
  // The integration is NOT indexed.
  ERROR: 'error',
  // The integration IS indexed, with a degradation (e.g. placeholder cover).
  WARNING: 'warning',
};

// The manifest fields kept by index-lite.json: what a consumer that only
// lists the catalog (the website, a search page) needs to present and filter
// an integration. Everything else — the install-time contracts (config_schema,
// account_schema, widgets, scene triggers and actions, energy contracts…),
// which weigh most of index.json — stays in index.json only. An allowlist on
// purpose: a field added to the manifest contract later does not inflate the
// lite index unless it is listed here.
export const LITE_INDEX_MANIFEST_FIELDS = [
  'manifest_version',
  'type',
  'name',
  'description',
  'version',
  'docker_image',
  'gladys_version',
  'transports',
  // read by the catalog search and the country filter of the Gladys catalog
  // (integration-catalog-categories.md §4)
  'keywords',
  'countries',
];

// Code rule of the `keywords` manifest field, on top of the schema shape:
// each term is compared once trimmed and lowercased ("WiiM" and " wiim" are
// the same term for a search that ignores case), and must still reach the
// minimum length once trimmed. Same rule as the Gladys core validator.
export const KEYWORD_MIN_LENGTH = 2;
