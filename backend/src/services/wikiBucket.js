// Structured-data ("Bucket") client for runescape.wiki's WeirdGloop Bucket
// extension — a SQL-ish query API over the wiki's curated datasets.
// Docs: https://meta.weirdgloop.org/w/Extension:Bucket/Api
//
// This is the "beyond the guide pages" data source: production recipes,
// the structured money-making-guide dataset, and every shop's stock lines.
const axios = require('axios');
const upstreamLimiter = require('./upstreamLimiter');
const { USER_AGENT } = require('./upstreamPolite');

const API_URL = 'https://runescape.wiki/api.php';
const PAGE_SIZE = 500;
const MAX_RETRIES = 4;
// Hard ceiling for one bucket read. The buckets this app fetches are bounded
// (<= ~20k rows), so hitting it means the upstream is not advancing the
// offset (or the bucket is growing under the read) and the paginator must
// stop instead of looping forever and growing its rows without bound.
const MAX_ROWS = 100000;

// A 200 response whose body is neither {error} nor {bucket: [...]} is
// UNREADABLE, not empty: reading it as [] makes fetchAllRows report
// end-of-data, and wikiHarvest's replace sweep then deletes every stored
// wiki-sourced method. It must reject into the caller's error path instead.
// Not retried — the same request would answer the same unreadable shape.
class UnreadableBucketResponse extends Error {
  constructor(message) {
    super(message);
    this.name = 'UnreadableBucketResponse';
  }
}

// Short readable preview of an unreadable body for the error message.
function describeBody(data) {
  let text;
  try {
    text = typeof data === 'string' ? data : JSON.stringify(data);
  } catch {
    text = null;
  }
  return text == null ? String(data) : String(text).slice(0, 200);
}

const http = axios.create({
  timeout: 30000,
  headers: {
    'User-Agent': USER_AGENT
  }
});

// The Bucket string literal is backslash-escaped, so the backslash itself is
// escaped before the quote: escaping only the quote lets a value ending in
// `\` escape the closing quote and break the whole query.
function quote(value) {
  return String(value).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

// One Bucket condition table: {'column','value'}.
function condition(column, value) {
  return `{'${column}','${quote(value)}'}`;
}

function buildQuery(bucket, select, options = {}) {
  let query = `bucket('${bucket}')`;
  if (select && select.length) {
    query += `.select(${select.map((c) => `'${c}'`).join(',')})`;
  }
  if (options.where) {
    const { column, value } = options.where;
    query += `.where('${column}','${quote(value)}')`;
  }
  // Exclude a page category (the wiki modules' `.where(bucket.Not(...))`).
  if (options.whereNotCategory) {
    query += `.where(bucket.Not('${quote(options.whereNotCategory)}'))`;
  }
  // Match a page category: the wiki modules' own bare-string where
  // (Module:Cooking burn level table's `.where('Category:...')`).
  if (options.whereCategory) {
    query += `.where('${quote(options.whereCategory)}')`;
  }
  // Match any of several values on one column (`.where(bucket.Or(...))`).
  if (options.whereAny && Array.isArray(options.whereAny.values) && options.whereAny.values.length) {
    const { column, values } = options.whereAny;
    const conditions = values.map((value) => condition(column, value)).join(',');
    query += `.where(bucket.Or(${conditions}))`;
  }
  query += `.limit(${options.limit || PAGE_SIZE}).offset(${options.offset || 0})`;
  return `${query}.run()`;
}

async function fetchPage(bucket, select, options, offset) {
  const query = buildQuery(bucket, select, { ...options, offset });
  let delay = 2000;
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    try {
      // Start slot from the process-wide politeness budget: bucket pages go
      // out one reserved start at a time, spaced from every other client.
      await upstreamLimiter.reserve();
      const response = await http.get(API_URL, {
        params: { action: 'bucket', format: 'json', query }
      });
      const data = response.data;
      if (data && data.error) {
        throw new Error(`Bucket query error: ${data.error}`);
      }
      if (Array.isArray(data?.bucket)) {
        // A genuine empty page is a valid end-of-data answer for the
        // paginator above.
        return data.bucket;
      }
      throw new UnreadableBucketResponse(
        `Unexpected Bucket response shape for bucket '${bucket}' at offset ${offset} ` +
          `(expected {bucket: [...]}): ${describeBody(data)}`
      );
    } catch (error) {
      // An unreadable body is not a transport fault: retrying cannot help,
      // so it goes straight to the harvest's error path.
      if (error instanceof UnreadableBucketResponse) throw error;
      const retryable = error.response?.status === 429 || error.code === 'ECONNABORTED' || !error.response;
      if (!retryable || attempt === MAX_RETRIES) {
        throw error;
      }
      const retryAfter = Number(error.response?.headers?.['retry-after']);
      const waitMs = Number.isFinite(retryAfter) && retryAfter > 0
        ? Math.min(retryAfter * 1000, 60000)
        : delay;
      if (error.response?.status === 429) {
        // The server asked us to slow down: slow the shared budget, so every
        // client backs off with us. The retry below re-enters reserve(),
        // which waits out the penalty.
        upstreamLimiter.slowDown(waitMs);
      } else {
        // Local network fault: pace only our own retry — not the server
        // asking everyone to slow down.
        await new Promise((resolve) => setTimeout(resolve, waitMs));
      }
      delay = Math.min(delay * 2, 60000);
    }
  }
  return []; // unreachable
}

/**
 * Fetch every row of a bucket in paginated batches. Calls onProgress(done)
 * after each page. Rows are accumulated and returned whole; the buckets used
 * here are bounded, and a read that passes MAX_ROWS is rejected rather than
 * accumulated further.
 */
async function fetchAllRows(bucket, select, options = {}, onProgress = null) {
  const all = [];
  const limit = options.limit || PAGE_SIZE;
  let offset = 0;
  // Iterate until a page comes back short; the API has no total count. A
  // full page past the row cap means the upstream is not advancing: stop
  // with an error naming the cap and the bucket instead of looping forever.
  for (;;) {
    const page = await fetchPage(bucket, select, options, offset);
    all.push(...page);
    if (onProgress) onProgress(all.length);
    if (page.length < limit) break;
    if (all.length > MAX_ROWS) {
      throw new Error(
        `Bucket '${bucket}' exceeded the ${MAX_ROWS}-row fetch cap after ${all.length} rows ` +
          `(offset ${offset}): the API keeps returning full pages, so the read was stopped.`
      );
    }
    offset += page.length;
  }
  return all;
}

module.exports = { fetchAllRows, buildQuery, API_URL };
