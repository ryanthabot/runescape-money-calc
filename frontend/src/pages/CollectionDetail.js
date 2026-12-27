import { useState, useEffect, useCallback, useRef } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import {
  getCollection, getPrices, searchItems, addCollectionItem,
  updateCollectionItem, deleteCollectionItem, reorderCollection,
  updateCollection, getApiErrorMessage
} from '../api';
import { formatGp, formatNumber } from '../money';
import ConfirmModal from '../components/ConfirmModal';
import DataStatus from '../components/DataStatus';
import EmptyState from '../components/EmptyState';
import SkeletonList from '../components/SkeletonList';
import ItemIcon, { itemIconUrl } from '../components/ItemIcon';
import ItemName from '../components/ItemName';
import UnknownFigure from '../components/UnknownFigure';
import WikiLink from '../components/WikiLink';
import WikiAttribution from '../components/WikiAttribution';
import { ChevronUpIcon, ChevronDownIcon, CoinsIcon, ArrowLeftIcon, InboxIcon } from '../components/icons';
import { oldestInstant, priceAgeAt } from '../priceAge';
import '../styles/CollectionDetail.css';

// The oldest of the chunks' instants: the page's figures are as fresh as its
// stalest chunk (priceAge.js).
function oldestChunkInstant(responses) {
  return oldestInstant(responses.map((response) => response.data && response.data.fetchedAt));
}

function CollectionDetail() {
  const { id } = useParams();
  const navigate = useNavigate();

  const [collection, setCollection] = useState(null);
  // The id the collection on screen was loaded for. The route re-uses this
  // component when the player moves between collections, so the skeleton
  // reads from this: until the answer names the route's own id, nothing of
  // a collection the route has moved past renders — its rows least of all.
  const [loadedId, setLoadedId] = useState(null);
  // The page's own load failure (the banner with the Retry) is kept apart
  // from mutation feedback: a Retry re-runs the load, which is not what a
  // failed search, add or remove wants to offer.
  const [loadError, setLoadError] = useState(null);
  const [error, setError] = useState(null);

  const [editingNotes, setEditingNotes] = useState(false);
  const [notesValue, setNotesValue] = useState('');

  const [showAddForm, setShowAddForm] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState([]);
  const [searching, setSearching] = useState(false);
  const [selectedItem, setSelectedItem] = useState(null);
  const [addQuantity, setAddQuantity] = useState(1);
  const [adding, setAdding] = useState(false);

  const [editingQuantity, setEditingQuantity] = useState(null);
  const [newQuantity, setNewQuantity] = useState(1);

  const [deleteConfirm, setDeleteConfirm] = useState(null);

  // The prices answer for one asking of the rows: { items, prices,
  // fetchedAt } — the prices map and the instant it ages by (the catalogue's
  // last fetch), kept with the exact rows array they were asked for. Figures
  // and their instant land as one state update, so neither is ever shown
  // without the other; what the rows on screen read is derived below.
  const [priceAnswer, setPriceAnswer] = useState(null);
  // The state of the one prices asking a visit makes: a failure is an error
  // state — visible, recoverable — never silence, and never the honest
  // unknown answer the rows would otherwise read as.
  const [pricesLoading, setPricesLoading] = useState(false);
  const [pricesError, setPricesError] = useState(null);

  // The collection is fetched without touching state first: every update
  // happens in the answer's (or the failure's) own callback, so the
  // skeleton a move to another collection shows comes from the derivation
  // below — the commit before the fetch starts can never render the
  // previous collection's rows either.
  const collectionRequestRef = useRef(0);
  const pricesRequestRef = useRef(0);

  const fetchCollection = useCallback((collectionId) => {
    const requestId = collectionRequestRef.current + 1;
    collectionRequestRef.current = requestId;

    getCollection(collectionId)
      .then((response) => {
        if (requestId !== collectionRequestRef.current) return; // a newer request owns the page
        setCollection(response.data);
        setLoadedId(collectionId);
        setNotesValue(response.data.notes || '');
        setLoadError(null);
      })
      .catch((err) => {
        if (requestId !== collectionRequestRef.current) return;
        console.error('Fetch error:', err);
        setLoadedId(collectionId);
        if (err.response?.status === 404) {
          setLoadError('Collection not found');
        } else {
          setLoadError(getApiErrorMessage(err, 'Failed to load collection'));
        }
      });
  }, []);

  useEffect(() => {
    fetchCollection(id);

    return () => {
      // A request still out when its effect is left belongs to no one.
      collectionRequestRef.current += 1;
    };
  }, [id, fetchCollection]);

  // Re-run the collection's own load: the page goes back to its skeleton
  // until the retry answers.
  const retryCollection = () => {
    setLoadError(null);
    setLoadedId(null);
    fetchCollection(id);
  };

  // One asking of the rows' prices, in chunks of 100 ids. Called when the
  // collection's items change, and again by the price-error banner's Retry.
  // No state is written until an answer (or a failure) is in hand: while the
  // request is out the rows read as loading (the derivation below), so
  // their first commit — before this request even starts — is the
  // placeholder, never the unknown marker.
  const fetchPrices = useCallback((items) => {
    const ids = items.map((item) => item.api_item_id);
    const chunks = [];
    for (let i = 0; i < ids.length; i += 100) {
      chunks.push(ids.slice(i, i + 100));
    }

    const requestId = pricesRequestRef.current + 1;
    pricesRequestRef.current = requestId;
    setPricesLoading(true);
    setPricesError(null);

    Promise.all(chunks.map((chunk) => getPrices(chunk)))
      .then((responses) => {
        if (requestId !== pricesRequestRef.current) return; // a newer asking owns the rows
        const prices = {};
        responses.forEach((response) => {
          // Backend returns { fetchedAt, prices: { [itemId]: { price, timestamp, source, ... } } }.
          // Keep the whole entry: price: null (source 'unknown') is the honest
          // answer for an item nothing prices and must stay distinguishable
          // from a real 0 gp, so it never folds into the totals as zero
          // (SavedItems.js keeps the entry for the same reason).
          const priceMap = response.data.prices || {};
          Object.keys(priceMap).forEach((key) => {
            prices[key] = priceMap[key];
          });
        });
        setPriceAnswer({ items, prices, fetchedAt: oldestChunkInstant(responses) });
        setPricesLoading(false);
      })
      .catch((err) => {
        if (requestId !== pricesRequestRef.current) return;
        console.error('Error fetching prices:', err);
        setPricesError(getApiErrorMessage(err, 'Could not load prices'));
        // The request failed: the rows stop loading and keep what the last
        // answer priced them at — a failed refetch never wipes the figures
        // it could not replace. Prices are keyed by item id, so an answer
        // to other rows still prices these wherever the ids meet; rows no
        // answer ever priced read as unavailable (the derivation below),
        // never as the honest unknown the marker stands for.
        setPriceAnswer((previous) => ({
          items,
          prices: previous ? previous.prices : null,
          fetchedAt: previous ? previous.fetchedAt : null
        }));
        setPricesLoading(false);
      });
  }, []);

  useEffect(() => {
    if (!collection?.items) return undefined;
    fetchPrices(collection.items);

    return () => {
      // A request still out when its effect is left belongs to no one.
      pricesRequestRef.current += 1;
    };
  }, [collection?.items, fetchPrices]);

  // What the rows on screen read: the prices answer that was asked for these
  // very rows. The commit that first shows a set of rows — before the prices
  // effect has even run — and every later commit while that request is out
  // have no answer for them yet, so the rows read as loading and render
  // their placeholders: never the unknown marker, never the unpriced note,
  // and never another asking's figures. A failed request settles its rows
  // the same way (see fetchPrices), keeping what the last answer priced
  // them at.
  const pricesForRows =
    priceAnswer && collection?.items && priceAnswer.items === collection.items
      ? priceAnswer
      : null;
  const loadingPrices = Boolean(collection?.items?.length) && !pricesForRows;
  const itemPrices = pricesForRows?.prices || {};
  const pricesFetchedAt = pricesForRows ? pricesForRows.fetchedAt : null;

  // The skeleton: until the answer names the route's own id — on mount, and
  // while a move to another collection is out.
  const loading = loadedId !== id;

  const handleSearch = async (e) => {
    e.preventDefault();
    if (!searchQuery.trim()) return;

    try {
      setSearching(true);
      setError(null);
      const response = await searchItems(searchQuery);
      setSearchResults(response.data.items || []);
    } catch (err) {
      console.error('Search error:', err);
      setError(getApiErrorMessage(err, 'Search failed'));
    } finally {
      setSearching(false);
    }
  };

  const handleAddItem = async () => {
    if (!selectedItem || adding) return;

    try {
      setAdding(true);
      setError(null);
      const response = await addCollectionItem(id, {
        item_name: selectedItem.name,
        api_item_id: selectedItem.id,
        quantity: addQuantity
      });
      setCollection({
        ...collection,
        items: [...collection.items, response.data.item]
      });
      setShowAddForm(false);
      setSearchQuery('');
      setSearchResults([]);
      setSelectedItem(null);
      setAddQuantity(1);
    } catch (err) {
      console.error('Add error:', err);
      setError(getApiErrorMessage(err, 'Failed to add item'));
    } finally {
      setAdding(false);
    }
  };

  const handleUpdateQuantity = async (itemId) => {
    setError(null);
    try {
      await updateCollectionItem(id, itemId, {
        quantity: newQuantity
      });
      setCollection({
        ...collection,
        items: collection.items.map(item =>
          item.id === itemId ? { ...item, quantity: newQuantity } : item
        )
      });
      setEditingQuantity(null);
    } catch (err) {
      console.error('Update error:', err);
      setError(getApiErrorMessage(err, 'Failed to update quantity'));
    }
  };

  const handleDeleteItem = async (itemId) => {
    setError(null);
    try {
      await deleteCollectionItem(id, itemId);
      setCollection({
        ...collection,
        items: collection.items.filter(item => item.id !== itemId)
      });
      setDeleteConfirm(null);
    } catch (err) {
      console.error('Delete error:', err);
      setError(getApiErrorMessage(err, 'Failed to remove item'));
    }
  };

  const handleMoveItem = async (itemIndex, direction) => {
    const newItems = [...collection.items];
    const targetIndex = direction === 'up' ? itemIndex - 1 : itemIndex + 1;

    // Swap items in the array
    [newItems[itemIndex], newItems[targetIndex]] = [newItems[targetIndex], newItems[itemIndex]];

    // Create new sort order for all items
    const itemOrders = newItems.map((item, index) => ({
      item_id: item.id,
      sort_order: index + 1
    }));

    try {
      setError(null);
      await reorderCollection(id, itemOrders);

      // Update local state with new order
      setCollection({
        ...collection,
        items: newItems.map((item, index) => ({ ...item, sort_order: index + 1 }))
      });
    } catch (err) {
      console.error('Reorder error:', err);
      setError(getApiErrorMessage(err, 'Failed to reorder items'));
    }
  };

  const handleUpdateNotes = async () => {
    setError(null);
    try {
      await updateCollection(id, {
        notes: notesValue
      });
      setCollection({ ...collection, notes: notesValue });
      setEditingNotes(false);
    } catch (err) {
      console.error('Update notes error:', err);
      setError(getApiErrorMessage(err, 'Failed to update notes'));
    }
  };

  const handleExport = () => {
    const exportData = {
      collection_name: collection.collection_name,
      notes: collection.notes,
      items: collection.items,
      exported_at: new Date().toISOString()
    };
    const dataStr = JSON.stringify(exportData, null, 2);
    const dataBlob = new Blob([dataStr], { type: 'application/json' });
    const url = URL.createObjectURL(dataBlob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `collection-${collection.collection_name}.json`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  // The price entry the catalogue answered for a row, if any. An id the
  // catalogue omitted has no entry either.
  const priceEntry = (item) => itemPrices[String(item.api_item_id)];

  // A row's unit price: a number when a source supplied one, null when the
  // answer was price: null (source 'unknown') or the id was left out — the
  // unknown marker renders, never a fabricated 0 gp.
  const getItemPrice = (item) => {
    const entry = priceEntry(item);
    return entry && Number.isFinite(entry.price) ? entry.price : null;
  };

  // A row's subtotal is price × quantity; null when its price is unknown, so
  // an unpriced item can never quietly count as zero.
  const getItemSubtotal = (item) => {
    const price = getItemPrice(item);
    return price === null ? null : price * item.quantity;
  };

  // The grand total sums the priced rows; null when no row has a price, so a
  // collection with nothing priced never reads as a real 0 gp. The unpriced
  // rows are named by the total's annotation (unpricedCount).
  const calculateTotalCost = () => {
    if (!collection?.items) return null;
    const subtotals = collection.items.map(getItemSubtotal);
    return subtotals.some((subtotal) => subtotal !== null)
      ? subtotals.reduce((sum, subtotal) => sum + (subtotal ?? 0), 0)
      : null;
  };

  // How many rows have no price — the grand total's annotation names them.
  const unpricedCount = collection?.items
    ? collection.items.filter((item) => getItemSubtotal(item) === null).length
    : 0;

  // Whether the row shows a priced figure at all: an unpriced row has nothing
  // to age.
  const hasPrice = (item) => getItemPrice(item) !== null;

  // The instant a row's priced figures age by (priceAge.js): the feed's own
  // for a feed-priced figure, the catalogue fetch for a catalogue-priced one,
  // null when none is known — the shared em dash stands in, never a guessed
  // age. The unit price and the subtotal are priced by the same figure, so
  // one marker ages both.
  const priceAge = (item) => priceAgeAt(priceEntry(item), pricesFetchedAt);

  // The grand total is as old as its stalest priced row (the app's rule: a
  // summary is as fresh as its stalest figure); rows with no figure or no
  // instant stand outside the comparison. null when no priced row names an
  // instant.
  const totalAgeAt = oldestInstant(
    (collection?.items || []).filter(hasPrice).map(priceAge).filter(Boolean)
  );

  // A prices asking that is out (the rows' first load, or a retry) or has
  // failed reads on every figure cell: a row the last answer priced keeps
  // its figure; one it did not shows the placeholder or the failure's
  // 'Unavailable' — never the honest unknown marker, which is the answer
  // for items nothing prices, not for a request that failed.
  const pricesPending = loadingPrices || pricesLoading;
  const showUnknownMarker = !pricesPending && !pricesError;

  // A row's unit-price cell: the figure, the loading placeholder, the
  // failure's 'Unavailable', or the honest unknown em dash — in that order.
  const unitPriceDisplay = (item) => {
    const price = getItemPrice(item);
    if (price !== null) return formatGp(price, { compact: true });
    if (pricesPending) return 'Loading…';
    if (pricesError) return 'Unavailable';
    return formatGp(null, { compact: true });
  };

  // A row's subtotal cell, by the same rule as its unit price.
  const subtotalDisplay = (item) => {
    const subtotal = getItemSubtotal(item);
    if (subtotal !== null) return formatGp(subtotal, { compact: true });
    if (pricesPending) return '…';
    if (pricesError) return 'Unavailable';
    return formatGp(null, { compact: true });
  };

  // The grand total, by the same rule; a total the previous answer could
  // still stand on keeps standing during a failed refetch.
  const totalCostDisplay = () => {
    const total = calculateTotalCost();
    if (total !== null) return formatGp(total);
    if (pricesPending) return 'Calculating…';
    if (pricesError) return 'Unavailable';
    return formatGp(null);
  };

  // Calculate total quantity of items
  const calculateTotalQuantity = () => {
    if (!collection?.items) return 0;
    return collection.items.reduce((sum, item) => sum + item.quantity, 0);
  };

  if (loading) {
    return (
      <div className="collection-detail-page">
        <SkeletonList rows={5} label="Loading collection" />
      </div>
    );
  }

  // The load error replaces whatever is on screen: a failure always belongs
  // to the route's own id (the request guard sees to it), so when the route
  // moves here from a collection that did load, its rows must not stay
  // under the new URL while the load failed — master showed the error line
  // in that case, and this page must never show less than it did. `loading`
  // is checked first, so a move on from the error page is still the
  // skeleton, and retryCollection resets loadedId for the same reason.
  if (loadError) {
    return (
      <div className="collection-detail-page">
        <div className="error-message" role="alert" aria-live="assertive">
          <span>{loadError}</span>
          <button type="button" className="ds-btn ds-btn--sm" onClick={retryCollection}>
            Retry
          </button>
        </div>
        <button onClick={() => navigate('/collections')} className="back-button">
          Back to Collections
        </button>
      </div>
    );
  }

  return (
    <div className="collection-detail-page">
      <div className="page-header">
        <button onClick={() => navigate('/collections')} className="back-button" aria-label="Back to collections">
          <ArrowLeftIcon size={16} /> Back
        </button>
        <h2 className="page-title">{collection.collection_name}</h2>
        <button className="export-button" onClick={handleExport}>
          Export
        </button>
      </div>

      <WikiAttribution />

      {error && <div className="error-message" role="alert" aria-live="assertive">{error}</div>}

      <div className="notes-section">
        <h3>Notes</h3>
        {editingNotes ? (
          <div className="notes-edit">
            <textarea
              value={notesValue}
              onChange={(e) => setNotesValue(e.target.value)}
              placeholder="Add notes about this collection..."
              rows={3}
            />
            <div className="notes-actions">
              <button onClick={handleUpdateNotes} className="save-btn">Save</button>
              <button
                onClick={() => {
                  setEditingNotes(false);
                  setNotesValue(collection.notes || '');
                }}
                className="cancel-btn"
              >
                Cancel
              </button>
            </div>
          </div>
        ) : (
          <div className="notes-display">
            <p>{collection.notes || 'No notes added.'}</p>
            <button onClick={() => setEditingNotes(true)} className="edit-btn">
              {collection.notes ? 'Edit Notes' : 'Add Notes'}
            </button>
          </div>
        )}
      </div>

      <div className="items-section">
        <div className="items-header">
          <h3>Items ({collection.items.length})</h3>
          {!showAddForm && (
            <button
              onClick={() => setShowAddForm(true)}
              className="add-item-button"
            >
              Add Item
            </button>
          )}
        </div>

        {pricesError && (
          <div className="error-message price-error" role="alert" aria-live="assertive">
            <span>{pricesError}</span>
            <button
              type="button"
              className="ds-btn ds-btn--sm"
              onClick={() => fetchPrices(collection.items)}
              disabled={pricesLoading}
            >
              Retry
            </button>
          </div>
        )}

        {showAddForm && (
          <div className="add-item-form">
            <form onSubmit={handleSearch} className="search-form">
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search for items..."
                className="search-input"
              />
              <button type="submit" disabled={searching}>
                {searching ? 'Searching...' : 'Search'}
              </button>
            </form>

            {searchResults.length > 0 && (
              <ul className="search-results">
                {searchResults.map(item => (
                  <li
                    key={item.id}
                    className={`search-result ${selectedItem?.id === item.id ? 'selected' : ''}`}
                  >
                    <button
                      type="button"
                      className="search-result-button"
                      onClick={() => setSelectedItem(item)}
                    >
                      <ItemIcon src={item.icon} name={item.name} className="item-icon" alt="" />
                      <span className="search-result-name">{item.name}</span>
                    </button>
                    {item.wiki_url && (
                      <WikiLink
                        href={item.wiki_url}
                        label="wiki ↗"
                        className="search-result-wiki-link"
                        showIcon={false}
                        onClick={(e) => e.stopPropagation()}
                      />
                    )}
                  </li>
                ))}
              </ul>
            )}

            {selectedItem && (
              <div className="selected-item">
                <span>Selected: {selectedItem.name}</span>
                <div className="quantity-input">
                  <label>Quantity:</label>
                  <input
                    type="number"
                    value={addQuantity}
                    onChange={(e) => setAddQuantity(Math.max(1, parseInt(e.target.value) || 1))}
                    min="1"
                  />
                </div>
                <button onClick={handleAddItem} disabled={adding}>
                  {adding ? 'Adding...' : 'Add to Collection'}
                </button>
              </div>
            )}

            <button
              onClick={() => {
                setShowAddForm(false);
                setSearchQuery('');
                setSearchResults([]);
                setSelectedItem(null);
              }}
              className="cancel-btn"
            >
              Cancel
            </button>
          </div>
        )}

        {collection.items.length === 0 ? (
          <EmptyState
            icon={InboxIcon}
            title="No items in this collection yet"
            hint="Add Grand Exchange items with quantities and the running cost totals itself."
            actionLabel="Add Item"
            onAction={() => setShowAddForm(true)}
          />
        ) : (
          <>
            <ul className="items-list">
              {collection.items.map((item, index) => {
                const unitPrice = getItemPrice(item);
                const subtotal = getItemSubtotal(item);
                return (
                  <li key={item.id} className="collection-item">
                  <div className="reorder-controls">
                    <button
                      onClick={() => handleMoveItem(index, 'up')}
                      disabled={index === 0}
                      className="reorder-btn"
                      aria-label={`Move ${item.item_name} up`}
                    >
                      <ChevronUpIcon size={14} />
                    </button>
                    <button
                      onClick={() => handleMoveItem(index, 'down')}
                      disabled={index === collection.items.length - 1}
                      className="reorder-btn"
                      aria-label={`Move ${item.item_name} down`}
                    >
                      <ChevronDownIcon size={14} />
                    </button>
                  </div>
                  <div className="item-info">
                    <ItemIcon src={itemIconUrl(item.item_name)} name={item.item_name} className="item-icon" />
                    <span className="item-name" title={item.item_name}>
                      <ItemName name={item.item_name} wikiUrl={item.wiki_url} />
                    </span>
                    <span className="unit-line">
                      <span className={`item-unit-price${showUnknownMarker && unitPrice === null ? ' rs-figure--unknown' : ''}`}>
                        {unitPriceDisplay(item)}
                        {!pricesPending && unitPrice !== null && ' ea'}
                      </span>
                      {/* The row figures' age: the shared chip — the feed
                          instant for a feed-priced figure, the catalogue
                          fetch for a catalogue-priced one — or the shared em
                          dash when no instant is known. Never a guessed age;
                          an unpriced row has no figure to age. */}
                      {!loadingPrices && unitPrice !== null && (
                        priceAge(item)
                          ? <DataStatus updatedAt={priceAge(item)} />
                          : <UnknownFigure />
                      )}
                    </span>
                  </div>

                  {editingQuantity === item.id ? (
                    <div className="quantity-edit">
                      <input
                        type="number"
                        value={newQuantity}
                        onChange={(e) => setNewQuantity(Math.max(1, parseInt(e.target.value) || 1))}
                        min="1"
                        aria-label={`New quantity for ${item.item_name}`}
                      />
                      <button onClick={() => handleUpdateQuantity(item.id)} className="save-btn">Save</button>
                      <button onClick={() => setEditingQuantity(null)} className="cancel-btn">Cancel</button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      className="item-quantity"
                      onClick={() => {
                        setEditingQuantity(item.id);
                        setNewQuantity(item.quantity);
                      }}
                      title="Click to edit quantity"
                      aria-label={`Quantity: ${item.quantity}. Click to edit.`}
                    >
                      ×{formatNumber(item.quantity)}
                    </button>
                  )}

                  <span className={`item-subtotal${showUnknownMarker && subtotal === null ? ' rs-figure--unknown' : ''}`}>
                    {subtotalDisplay(item)}
                  </span>

                  <div className="item-actions">
                    <button
                      onClick={() => setDeleteConfirm(item.id)}
                      className="delete-btn"
                      aria-label={`Remove ${item.item_name} from collection`}
                    >
                      Remove
                    </button>
                  </div>
                </li>
                );
              })}
            </ul>

            <div className="total-section">
              <div className="total-row">
                <span className="total-label">Total items</span>
                <span className="total-value">{formatNumber(calculateTotalQuantity())}</span>
              </div>
              <div className="total-row grand-total">
                <span className="total-label">
                  <CoinsIcon size={20} className="grand-total-coin" />
                  Total cost
                  {/* The total is as old as its stalest priced row: the
                      shared age chip, or the shared em dash when none of the
                      priced rows names an instant. Never a guessed age. */}
                  {!loadingPrices && calculateTotalCost() !== null && (
                    totalAgeAt
                      ? <DataStatus updatedAt={totalAgeAt} />
                      : <UnknownFigure />
                  )}
                </span>
                <span
                  className={`total-value grand-total-value${
                    showUnknownMarker && calculateTotalCost() === null
                      ? ' grand-total-unknown rs-figure--unknown'
                      : ''
                  }`}
                >
                  {totalCostDisplay()}
                </span>
              </div>
              {!pricesPending && !pricesError && unpricedCount > 0 && (
                <p className="total-note rs-figure--unknown">
                  {`${unpricedCount === 1 ? '1 item unpriced' : `${unpricedCount} items unpriced`} · not counted in the total`}
                </p>
              )}
            </div>
          </>
        )}
      </div>

      {deleteConfirm !== null && (
        <ConfirmModal
          title="Remove item from collection?"
          message="The item is removed from this collection. Saved items and Grand Exchange listings are not affected."
          confirmLabel="Remove item"
          onConfirm={() => handleDeleteItem(deleteConfirm)}
          onCancel={() => setDeleteConfirm(null)}
        />
      )}
    </div>
  );
}

export default CollectionDetail;
