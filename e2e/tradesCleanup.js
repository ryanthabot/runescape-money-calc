// The cleanup an e2e spec runs for the trades it seeded through the API:
// one DELETE per id, every response asserted. Playwright's API request
// context resolves whatever the status code is, so a failed DELETE never
// throws on its own — an unasserted cleanup fails silently, leaves the
// spec's trades in the shared throwaway database (where they leak into later
// specs and the next run's export fixtures) and the suite stays green (#945).
// 200 deleted the trade; 404 means it was already gone; anything else — or a
// DELETE that cannot be sent at all — fails the run with the failed URL in
// the message, logged through `warn` first so the failure detail stays
// visible after the run ends.
async function deleteSeededTrades({ request, ids, baseUrl, label, warn = console.warn }) {
  for (const id of ids) {
    const url = `${baseUrl}/api/trades/${id}`;
    let response;
    try {
      response = await request.delete(url);
    } catch (error) {
      warn(`${label}: cleanup failed:`, error.message);
      throw new Error(`${label}: cleanup DELETE ${url} failed: ${error.message}`);
    }
    if (response.status() !== 200 && response.status() !== 404) {
      warn(`${label}: cleanup failed:`, `DELETE ${url} answered ${response.status()}`);
      throw new Error(
        `${label}: cleanup DELETE ${url} answered ${response.status()}, expected 200 or 404`
      );
    }
  }
}

module.exports = { deleteSeededTrades };
