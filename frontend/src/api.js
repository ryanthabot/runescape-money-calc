import axios from 'axios';
import { resolveApiBaseUrl } from './apiBaseUrl';

// Single HTTP layer for every backend call the app makes. Where it calls is
// decided by apiBaseUrl.js: VITE_API_URL, else the dev server's default port,
// else the page's own origin (a built app is served by its own backend).
const api = axios.create({
  baseURL: resolveApiBaseUrl(import.meta.env),
  timeout: 30000,
});

// Normalize axios/network failures into a human-readable message:
// backend error detail first, then any response message, then the
// axios/network error, then a friendly fallback.
export function getApiErrorMessage(err, fallback = 'Request failed. Please try again.') {
  return (
    err?.response?.data?.error?.message ||
    err?.response?.data?.message ||
    err?.message ||
    fallback
  );
}

// Search & item details
export const searchItems = (query) => api.get('/api/search', { params: { query } });
// Global search (Ctrl+K): items, methods and guides in one response.
export const searchAll = (query) => api.get('/api/search/all', { params: { query } });
// Read-only item lookup by id (the Search page's deep link).
export const getSearchItem = (id) => api.get(`/api/search/${id}`);
// Opening an item is a read plus a view record: the detail request must
// succeed first, and recording the view is best-effort so a tracking failure
// never stops the item page from opening.
export const getItemDetail = async (id) => {
  const detail = await api.get(`/api/search/${id}`);
  try {
    await api.post(`/api/frequent_items/${id}/view`);
  } catch {
    // The view record is a convenience; the item still opened.
  }
  return detail;
};
// Batch prices: GET /api/prices?ids=a,b,c (callers chunk to 100 ids per request)
export const getPrices = (ids) => api.get('/api/prices', { params: { ids: ids.join(',') } });

// Live reported-trade prices: GET /api/prices/live?ids=a,b,c
export const getLivePrices = (ids) => api.get('/api/prices/live', { params: { ids: ids.join(',') } });

// Saved items
export const getSavedItems = () => api.get('/api/saved_items');
export const getSavedGroups = () => api.get('/api/saved_items/groups');
export const createSavedItem = (data) => api.post('/api/saved_items', data);
export const updateSavedItem = (id, data) => api.put(`/api/saved_items/${id}`, data);
export const deleteSavedItem = (id) => api.delete(`/api/saved_items/${id}`);

// Frequent items
export const getFrequentItems = () => api.get('/api/frequent_items');
export const togglePin = (id, isPinned) => api.put(`/api/frequent_items/${id}/pin`, { is_pinned: isPinned });
export const deleteFrequentItem = (id) => api.delete(`/api/frequent_items/${id}`);
// DELETE /api/frequent_items clears the unpinned rows only
export const clearUnpinnedFrequent = () => api.delete('/api/frequent_items');

// Watchlist: the items the player tracks, in their own order, with a note each
// and the price right now (its kind and age; an unknown price is null). POST
// answers 409 for an item already watched and 404 for one the catalogue
// lacks; PATCH /:id sets the note or the position; DELETE /:id removes it.
export const getWatchlist = () => api.get('/api/watchlist');
export const addToWatchlist = (data) => api.post('/api/watchlist', data);
export const updateWatchlistItem = (id, data) => api.patch(`/api/watchlist/${id}`, data);
export const removeFromWatchlist = (id) => api.delete(`/api/watchlist/${id}`);

// Price alerts (Goal 6): the rules the player has armed on an item's guide
// price, evaluated by the backend after each hourly market snapshot. GET
// lists them newest first (`?state=active|triggered` narrows it); POST arms
// one; DELETE /:id removes it and POST /:id/rearm returns a fired alert to
// active with today's guide price as its new base. POST /evaluate runs the
// poller's evaluation now — no page calls it; the end-to-end suite does.
export const getPriceAlerts = (params) => api.get('/api/price_alerts', { params });
export const createPriceAlert = (data) => api.post('/api/price_alerts', data);
export const deletePriceAlert = (id) => api.delete(`/api/price_alerts/${id}`);
export const rearmPriceAlert = (id) => api.post(`/api/price_alerts/${id}/rearm`);

// Collections
export const getCollections = () => api.get('/api/collections');
export const getCollection = (id) => api.get(`/api/collections/${id}`);
export const createCollection = (data) => api.post('/api/collections', data);
export const updateCollection = (id, data) => api.put(`/api/collections/${id}`, data);
export const deleteCollection = (id) => api.delete(`/api/collections/${id}`);
export const addCollectionItem = (id, data) => api.post(`/api/collections/${id}/items`, data);
export const updateCollectionItem = (id, itemId, data) => api.put(`/api/collections/${id}/items/${itemId}`, data);
export const deleteCollectionItem = (id, itemId) => api.delete(`/api/collections/${id}/items/${itemId}`);
export const reorderCollection = (id, itemOrders) => api.put(`/api/collections/${id}/reorder`, { item_orders: itemOrders });

// Market data (price history, screener, high-alch)
export const getScreener = (params) => api.get('/api/market/screener', { params });
export const getAlch = (params) => api.get('/api/market/alch', { params });
// One item's price history. Without params, the legacy last-90-day view;
// with `{ days: N }` (1..400) the ranged read — the app's own history over
// the last N UTC days, hourly rows inside the archive's hourly serving and
// one point per day beyond it, every point with its kind and age.
export const getItemHistory = (itemId, params) => api.get(`/api/market/history/${itemId}`, { params });
export const getMarketSummary = () => api.get('/api/market/summary');
// The six wiki Grand Exchange market indexes (served from the backend cache).
export const getMarketIndexes = () => api.get('/api/market/indexes');
// How fresh the app's prices are: the last snapshot, the last live-price
// fetch, the catalogue's last fetch, and whether the last refresh failed. A
// read that never starts a refresh.
export const getMarketStatus = () => api.get('/api/market/status');
// What to offer for one item: GET /api/market/offer_hint?itemId=4151 — the
// suggested buy and sell from the reported-trade feed, and the margin before
// and after tax (null with a reason while a side has no suggestion).
export const getOfferHint = (itemId) => api.get('/api/market/offer_hint', { params: { itemId } });
// Curated price tables (rares, dyes, each boss's drops, each collection, and
// Jagex's Grand Exchange categories): GET /api/market/tables lists them with
// their counts; GET /api/market/tables/:id answers one, priced live from the
// catalogue. A table's id may carry a prefix (`boss:nex`), so it is encoded.
export const getMarketTables = () => api.get('/api/market/tables');
// A table's members come in chunks of at most 200 (the route's limit): the
// page asks for full chunks and appends them.
export const getMarketTable = (id, offset = 0) =>
  api.get(`/api/market/tables/${encodeURIComponent(String(id))}`, { params: { limit: 200, offset } });
// Where the app keeps the player's own data: the folder the database lives
// in, for the Settings page's backup note. A read that writes nothing and
// calls no upstream.
export const getStorage = () => api.get('/api/storage');

// Invention machine calculators: the alchemiser's per-item and per-hour profit.
// `charge_cost` (gp per machine charge) is optional; without it the backend
// uses the wiki-stated default.
export const getAlchemiserCalc = (params) => api.get('/api/calculators/alchemiser', { params });

// Smithing money-maker: ranked rows for a metal, from the wiki's Module:
// Smithing profit calculator.
export const getSmithingCalc = (params) => api.get('/api/calculators/smithing', { params });

// PvM drop calculator: value per kill and - at the player's own kill rate -
// per hour, from the harvested drop tables. `monster` is required,
// `kills_per_hour` optional.
export const getDropsCalc = (params) => api.get('/api/calculators/drops', { params });

// Skill XP calculator: what a level range costs and how long it takes, ranked
// by cost per XP. `skill` is required; `from`/`to` default to 1 and the cap.
export const getXpCalc = (params) => api.get('/api/calculators/xp', { params });

// One Invention machine beside the alchemiser: every conversion it performs,
// priced live and ranked by profit per hour. `params` carries the optional
// `charge_cost`, as the alchemiser's does.
export const getMachineCalc = (machine, params) =>
  api.get(`/api/calculators/machines/${encodeURIComponent(machine)}`, { params });

// Invention disassembly: the cheapest item per component at an Invention
// level. `component` is required; `invention_level` defaults to 1 (no
// junk-reduction research).
export const getDisassemblyCalc = (params) => api.get('/api/calculators/disassembly', { params });

// Farming money-maker: one seed through the wiki's harvest-lives yield
// formulation, priced live. `seed` is required; the rest are assumptions.
export const getFarmingCalc = (params) => api.get('/api/calculators/farming', { params });

// Archaeology collection costs, ranked by profit per XP. `collection`
// optionally narrows the answer to one collection.
export const getArchaeologyCalc = (params) => api.get('/api/calculators/archaeology', { params });

// Archaeology disassembly money-maker: every collection's artefacts excavated,
// restored and disassembled, ranked by profit per artefact. `collection` is an
// optional filter; `artefacts_per_hour` and `invention_level` are assumptions.
export const getArchaeologyDisassemblyCalc = (params) =>
  api.get('/api/calculators/archaeology/disassembly', { params });

// Methods (seed + custom + wiki-harvested)
export const getMethods = (params) => api.get('/api/methods', { params });
export const getMethod = (id) => api.get(`/api/methods/${id}`);
export const createMethod = (data) => api.post('/api/methods', data);
export const updateMethod = (id, data) => api.put(`/api/methods/${id}`, data);
export const deleteMethod = (id) => api.delete(`/api/methods/${id}`);
export const duplicateMethod = (id) => api.post(`/api/methods/${id}/duplicate`);
// Wiki method harvest — started by the Methods page button (or the startup
// refresh, never by a read); the UI polls the status to show progress.
export const harvestMethods = () => api.post('/api/methods/harvest');
export const getMethodsHarvestStatus = () => api.get('/api/methods/harvest-status');

// Shop deals (wiki-harvested shop stock vs GE prices)
export const getShopDeals = (params) => api.get('/api/shops/deals', { params });
export const getShopsHarvestStatus = () => api.get('/api/shops/harvest-status');
export const harvestShops = () => api.post('/api/shops/harvest');

// Where an item comes from (the item page's panel): shops that sell it and
// methods that make it, from the app's own harvested data.
export const getItemSources = (id) => api.get(`/api/items/${id}/sources`);

// Wiki money-making guides
export const getGuides = (params) => api.get('/api/guides', { params });
export const getGuide = (id) => api.get(`/api/guides/${id}`);
export const syncGuides = () => api.post('/api/guides/sync');
export const getGuidesSyncStatus = () => api.get('/api/guides/sync-status');
export const updateGuide = (id, data) => api.put(`/api/guides/${id}`, data);
export const refreshGuide = (id) => api.post(`/api/guides/${id}/refresh`);
export const duplicateGuide = (id) => api.post(`/api/guides/${id}/duplicate`);
export const resetGuide = (id) => api.post(`/api/guides/${id}/reset`);
export const deleteGuide = (id) => api.delete(`/api/guides/${id}`);

// Trade log. The list is one bounded page, newest first; `params` carries the
// filters (api_item_id, from, to) and the page (limit, offset).
export const getTrades = (params) => api.get('/api/trades', { params });
export const createTrade = (data) => api.post('/api/trades', data);
export const updateTrade = (id, data) => api.put(`/api/trades/${id}`, data);
export const deleteTrade = (id) => api.delete(`/api/trades/${id}`);
// The whole filtered set as RFC 4180 CSV, written by the server (its quoting
// and its formula-injection guard are its own), with the list's filters. It
// is read as a Blob so the page can hand it on as a file; the response's
// X-Trades-Excluded-Non-Iso header says how many rows a date filter dropped.
export const exportTrades = (params) =>
  api.get('/api/trades/export', { params, responseType: 'blob' });

// The offer reader (Vision Goal 9). `readOffer` sends one crop of a Grand
// Exchange offer slot — the only bytes the flow ever sends, to the local
// backend — as image/png, and answers { ok, fields, confidence, details } or
// { ok, reason }. `ingestOffer` records the confirmed fields once; the same
// offer again answers duplicate: true and adds nothing. offer_placed_at is
// not on the offer screen: the page supplies the instant.
export const readOffer = (blob) =>
  api.post('/api/trades/offer-reader', blob, { headers: { 'Content-Type': 'image/png' } });
export const ingestOffer = (data) => api.post('/api/trades/ingest', data);

export default api;
