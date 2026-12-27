// The cleanup an e2e spec runs for the rows it seeded through the API: one
// DELETE per URL, every response asserted. Playwright's API request context
// resolves whatever the status code is, so a failed DELETE never throws on
// its own — an unasserted cleanup fails silently, leaves the spec's rows in
// the shared throwaway database (where they leak into later specs and the
// next run's fixtures) and the suite stays green (#945).
// 200 deleted the row; 404 means it was already gone; anything else — or a
// DELETE that cannot be sent at all — fails the run with the failed URL in
// the message, logged through `warn` first so the failure detail stays
// visible after the run ends. Every DELETE is attempted even after one
// fails, so one blocked URL cannot hide the others behind the first error
// (#1159): the run's one error names every URL the cleanup could not clear.
async function deleteSeededUrls({ request, urls, label, warn = console.warn }) {
  const failures = [];
  for (const url of urls) {
    let response;
    try {
      response = await request.delete(url);
    } catch (error) {
      warn(`${label}: cleanup failed:`, `DELETE ${url} failed: ${error.message}`);
      failures.push(`cleanup DELETE ${url} failed: ${error.message}`);
      continue;
    }
    if (response.status() !== 200 && response.status() !== 404) {
      warn(`${label}: cleanup failed:`, `DELETE ${url} answered ${response.status()}`);
      failures.push(`cleanup DELETE ${url} answered ${response.status()}, expected 200 or 404`);
    }
  }
  if (failures.length > 0) {
    throw new Error(`${label}: ${failures.join('; ')}`);
  }
}

async function deleteSeededTrades({ request, ids, baseUrl, label, warn = console.warn }) {
  await deleteSeededUrls({
    request,
    urls: ids.map((id) => `${baseUrl}/api/trades/${id}`),
    label,
    warn
  });
}

module.exports = { deleteSeededTrades, deleteSeededUrls };
