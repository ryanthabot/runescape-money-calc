import { useState, useEffect, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  getSavedItems, getSavedGroups, updateSavedItem, deleteSavedItem,
  getPrices, getApiErrorMessage
} from '../api';
import { formatGp } from '../money';
import ConfirmModal from '../components/ConfirmModal';
import DataStatus from '../components/DataStatus';
import EmptyState from '../components/EmptyState';
import ItemName from '../components/ItemName';
import SkeletonList from '../components/SkeletonList';
import UnknownFigure from '../components/UnknownFigure';
import { StarIcon } from '../components/icons';
import { oldestInstant, priceAgeAt } from '../priceAge';
import '../styles/SavedItems.css';

// GET /api/prices accepts at most 100 ids per request.
const PRICE_CHUNK = 100;

function SavedItems() {
  const navigate = useNavigate();
  const [items, setItems] = useState([]);
  const [groups, setGroups] = useState([]);
  const [loading, setLoading] = useState(true);
  // The page's own load failure (the banner with the Retry) is kept apart
  // from mutation feedback: a Retry re-runs the load, which is not what a
  // failed update or delete wants to offer.
  const [loadError, setLoadError] = useState(null);
  const [error, setError] = useState(null);
  const [editingItem, setEditingItem] = useState(null);
  const [newGroupName, setNewGroupName] = useState('');
  const [filterGroup, setFilterGroup] = useState('all');
  const [deleteConfirm, setDeleteConfirm] = useState(null);
  // Guide prices by api_item_id, plus the state of the one price request a
  // visit makes. A missing entry is only "unknown" once the answer has
  // arrived: while loading it is a placeholder, after a failure it is an error.
  const [prices, setPrices] = useState({});
  // The instant the response names for its guide prices (the catalogue's last
  // fetch): the age of every figure the rows priced from the catalogue
  // fallback. Kept beside the prices it ages, so a retry keeps showing the
  // previous figures with their own instant until the new ones land.
  const [pricesFetchedAt, setPricesFetchedAt] = useState(null);
  const [pricesLoading, setPricesLoading] = useState(false);
  const [pricesError, setPricesError] = useState(null);

  const fetchPrices = useCallback(async (savedItems) => {
    // One id per item, however many saved rows share it.
    const ids = [...new Set(
      savedItems
        .map((item) => item.api_item_id)
        .filter((id) => id !== null && id !== undefined && id !== '')
        .map(String)
    )];

    if (ids.length === 0) {
      setPrices({});
      setPricesFetchedAt(null);
      setPricesError(null);
      return;
    }

    setPricesLoading(true);
    setPricesError(null);
    try {
      const chunks = [];
      for (let i = 0; i < ids.length; i += PRICE_CHUNK) {
        chunks.push(ids.slice(i, i + PRICE_CHUNK));
      }
      // Every chunk at once: the page asks once per visit, never per chunk.
      const responses = await Promise.all(chunks.map((chunk) => getPrices(chunk)));
      const loaded = {};
      responses.forEach((response) => {
        // Backend returns { fetchedAt, prices: { [itemId]: { price, timestamp, source, ... } } }.
        const priceMap = response.data.prices || {};
        Object.keys(priceMap).forEach((id) => {
          loaded[id] = priceMap[id];
        });
      });
      setPrices(loaded);
      setPricesFetchedAt(oldestInstant(responses.map((response) => response.data.fetchedAt)));
    } catch (err) {
      console.error('Price fetch error:', err);
      setPricesError(getApiErrorMessage(err, 'Could not load prices'));
    } finally {
      setPricesLoading(false);
    }
  }, []);

  const fetchItems = useCallback(async () => {
    try {
      setLoading(true);
      const [itemsRes, groupsRes] = await Promise.all([
        getSavedItems(),
        getSavedGroups()
      ]);
      const loadedItems = itemsRes.data.items || [];
      setItems(loadedItems);
      setGroups(groupsRes.data.groups || []);
      setLoadError(null);
      // Prices are a second request, so the list paints immediately with a
      // placeholder per row instead of waiting for the catalogue.
      fetchPrices(loadedItems);
    } catch (err) {
      console.error('Fetch error:', err);
      setLoadError(getApiErrorMessage(err, 'Failed to load saved items'));
    } finally {
      setLoading(false);
    }
  }, [fetchPrices]);

  useEffect(() => {
    fetchItems();
  }, [fetchItems]);

  const handleDelete = async (id) => {
    setError(null);
    try {
      await deleteSavedItem(id);
      setItems(items.filter(item => item.id !== id));
      setDeleteConfirm(null);
    } catch (err) {
      console.error('Delete error:', err);
      setError(getApiErrorMessage(err, 'Failed to delete item'));
    }
  };

  const handleUpdateGroup = async (id) => {
    setError(null);
    try {
      await updateSavedItem(id, {
        group_name: newGroupName || null
      });
      setItems(items.map(item =>
        item.id === id ? { ...item, group_name: newGroupName || null } : item
      ));
      if (newGroupName && !groups.includes(newGroupName)) {
        setGroups([...groups, newGroupName].sort());
      }
      setEditingItem(null);
      setNewGroupName('');
    } catch (err) {
      console.error('Update error:', err);
      setError(getApiErrorMessage(err, 'Failed to update item'));
    }
  };

  const startEditing = (item) => {
    setEditingItem(item.id);
    setNewGroupName(item.group_name || '');
  };

  const filteredItems = filterGroup === 'all'
    ? items
    : filterGroup === 'ungrouped'
      ? items.filter(item => !item.group_name)
      : items.filter(item => item.group_name === filterGroup);

  // The price entry the catalogue answered for a saved row, if any.
  const priceEntry = (item) => prices[String(item.api_item_id)];

  // Whether the row shows a priced figure at all: loading, unavailable, not
  // in the catalogue and unpriced rows have nothing to age.
  const hasPrice = (item) => {
    const entry = priceEntry(item);
    return Boolean(entry && Number.isFinite(entry.price));
  };

  // The instant a row's priced figures age by (priceAge.js): the feed's own
  // for a feed-priced figure, the catalogue fetch for a catalogue-priced one,
  // null when none is known — the shared em dash stands in, never a guessed
  // age.
  const priceAge = (item) => priceAgeAt(priceEntry(item), pricesFetchedAt);

  // A row's line total is price × quantity; null when its price is unknown,
  // so an unknown id can never quietly count as zero.
  const lineTotal = (item) => {
    const entry = priceEntry(item);
    return entry && Number.isFinite(entry.price) ? entry.price * item.quantity : null;
  };

  // The header total follows the group filter and reuses the loaded prices.
  const filteredTotal = filteredItems.reduce((sum, item) => sum + (lineTotal(item) ?? 0), 0);

  const filterLabel = filterGroup === 'all'
    ? 'all items'
    : filterGroup === 'ungrouped'
      ? 'ungrouped'
      : filterGroup;

  const hasPrices = Object.keys(prices).length > 0;

  // The header total is as old as its stalest priced row shown (the app's
  // rule: a summary is as fresh as its stalest figure); rows with no figure
  // or no instant stand outside the comparison, as the portfolio's summary
  // does. null when none of the shown priced rows names an instant.
  const headerAgeAt = oldestInstant(
    filteredItems.filter(hasPrice).map(priceAge).filter(Boolean)
  );

  const totalDisplay = pricesLoading
    ? 'Loading…'
    : pricesError && !hasPrices
      ? 'Unavailable'
      : formatGp(filteredTotal);

  // The per-row price cell: a price, a placeholder while loading, the error's
  // "Unavailable", or the honest "Not in the catalogue" once an answer came
  // back without this id.
  const priceDisplay = (item) => {
    const entry = priceEntry(item);
    if (entry) return formatGp(entry.price);
    if (pricesLoading) return 'Loading…';
    if (pricesError) return 'Unavailable';
    return 'Not in the catalogue';
  };

  const lineTotalDisplay = (item) => {
    const total = lineTotal(item);
    if (total !== null) return formatGp(total);
    return pricesLoading ? '…' : formatGp(null);
  };

  const handleExport = () => {
    const dataStr = JSON.stringify(items, null, 2);
    const dataBlob = new Blob([dataStr], { type: 'application/json' });
    const url = URL.createObjectURL(dataBlob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'saved_items.json';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  if (loading) {
    return (
      <div className="saved-items-page">
        <h2 className="page-title">Saved Items</h2>
        <SkeletonList rows={5} label="Loading saved items" />
      </div>
    );
  }

  return (
    <div className="saved-items-page">
      <div className="page-header">
        <h2 className="page-title">Saved Items</h2>
        {items.length > 0 && (
          <div className="saved-summary">
            <div className="saved-total" role="status">
              <span className="saved-total-label">Guide price total · {filterLabel}</span>
              <span className="saved-total-value">{totalDisplay}</span>
              {/* The total is as old as its stalest priced row shown: the
                  shared age chip, or the shared em dash when none of the
                  shown rows names an instant. Never a guessed age. */}
              {hasPrices && (
                headerAgeAt !== null
                  ? <DataStatus updatedAt={headerAgeAt} />
                  : <UnknownFigure />
              )}
            </div>
            <button className="export-button" onClick={handleExport}>
              Export Items
            </button>
          </div>
        )}
      </div>

      {loadError && (
        <div className="error-message" role="alert" aria-live="assertive">
          <span>{loadError}</span>
          <button
            type="button"
            className="ds-btn ds-btn--sm"
            onClick={() => fetchItems()}
          >
            Retry
          </button>
        </div>
      )}

      {error && <div className="error-message" role="alert" aria-live="assertive">{error}</div>}

      {pricesError && (
        <div className="error-message price-error" role="alert" aria-live="assertive">
          <span>{pricesError}</span>
          <button
            type="button"
            className="ds-btn ds-btn--sm"
            onClick={() => fetchPrices(items)}
            disabled={pricesLoading}
          >
            Retry
          </button>
        </div>
      )}

      {items.length === 0 ? (
        // A failed load is not an empty list: the error banner stands in for
        // what is unknown, never the empty state's "none yet".
        !loadError && (
          <EmptyState
            icon={StarIcon}
            title="No saved items yet"
            hint="Search the Grand Exchange and save items to price them side by side."
            actionLabel="Search items"
            onAction={() => navigate('/search')}
          />
        )
      ) : (
        <>
          <div className="filter-section">
            <label htmlFor="group-filter">Filter by group:</label>
            <select
              id="group-filter"
              value={filterGroup}
              onChange={(e) => setFilterGroup(e.target.value)}
              className="group-filter"
            >
              <option value="all">All Items</option>
              <option value="ungrouped">Ungrouped</option>
              {groups.map(group => (
                <option key={group} value={group}>{group}</option>
              ))}
            </select>
          </div>

          <ul className="saved-items-list">
            {filteredItems.map(item => (
              <li key={item.id} className="saved-item">
                <div className="item-info">
                  <ItemName className="item-name" name={item.item_name} wikiUrl={item.wiki_url} />
                  <span className="item-quantity">Qty: {item.quantity}</span>
                  {item.group_name && (
                    <span className="item-group">{item.group_name}</span>
                  )}
                </div>

                <div className="item-pricing">
                  <span className="price-line">
                    <span className="price-kind">Guide price (daily)</span>
                    {/* The figure's age: the shared chip — the feed instant
                        for a feed-priced figure, the catalogue fetch for a
                        catalogue-priced one — or the shared em dash when no
                        instant is known. Never a guessed age. */}
                    {hasPrice(item) && (
                      priceAge(item)
                        ? <DataStatus updatedAt={priceAge(item)} />
                        : <UnknownFigure />
                    )}
                    <span className={`item-price${priceEntry(item) ? '' : ' item-price-missing'}`}>
                      {priceDisplay(item)}
                    </span>
                  </span>
                  <span className="price-line">
                    <span className="price-kind">Line total</span>
                    <span className="item-line-total">{lineTotalDisplay(item)}</span>
                  </span>
                </div>

                <div className="item-actions">
                  {editingItem === item.id ? (
                    <div className="edit-group-form">
                      <input
                        type="text"
                        value={newGroupName}
                        onChange={(e) => setNewGroupName(e.target.value)}
                        placeholder="Group name"
                        className="group-input"
                        list="group-suggestions"
                      />
                      <datalist id="group-suggestions">
                        {groups.map(group => (
                          <option key={group} value={group} />
                        ))}
                      </datalist>
                      <button
                        className="save-btn"
                        onClick={() => handleUpdateGroup(item.id)}
                      >
                        Save
                      </button>
                      <button
                        className="cancel-btn"
                        onClick={() => {
                          setEditingItem(null);
                          setNewGroupName('');
                        }}
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <>
                      <button
                        className="edit-btn"
                        onClick={() => startEditing(item)}
                        aria-label={`Edit group for ${item.item_name}`}
                      >
                        Edit Group
                      </button>
                      <button
                        className="delete-btn"
                        onClick={() => setDeleteConfirm(item.id)}
                        aria-label={`Delete ${item.item_name}`}
                      >
                        Delete
                      </button>
                    </>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </>
      )}

      {deleteConfirm !== null && (
        <ConfirmModal
          title="Delete saved item?"
          message={`This removes the item from your saved list. The Grand Exchange listing is not affected.`}
          confirmLabel="Delete item"
          onConfirm={() => handleDelete(deleteConfirm)}
          onCancel={() => setDeleteConfirm(null)}
        />
      )}
    </div>
  );
}

export default SavedItems;
