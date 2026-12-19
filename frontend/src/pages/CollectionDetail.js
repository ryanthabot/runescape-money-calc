import { useState, useEffect, useCallback } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import {
  getCollection, getPrices, searchItems, addCollectionItem,
  updateCollectionItem, deleteCollectionItem, reorderCollection,
  updateCollection, getApiErrorMessage
} from '../api';
import { formatGp, formatNumber } from '../money';
import ConfirmModal from '../components/ConfirmModal';
import EmptyState from '../components/EmptyState';
import SkeletonList from '../components/SkeletonList';
import ItemIcon, { itemIconUrl } from '../components/ItemIcon';
import ItemName from '../components/ItemName';
import WikiLink from '../components/WikiLink';
import WikiAttribution from '../components/WikiAttribution';
import { ChevronUpIcon, ChevronDownIcon, CoinsIcon, ArrowLeftIcon, InboxIcon } from '../components/icons';
import '../styles/CollectionDetail.css';

function CollectionDetail() {
  const { id } = useParams();
  const navigate = useNavigate();

  const [collection, setCollection] = useState(null);
  const [loading, setLoading] = useState(true);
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

  const [itemPrices, setItemPrices] = useState({});
  const [loadingPrices, setLoadingPrices] = useState(false);
  const [pricesError, setPricesError] = useState(null);

  const fetchCollection = useCallback(async () => {
    try {
      setLoading(true);
      const response = await getCollection(id);
      setCollection(response.data);
      setNotesValue(response.data.notes || '');
      setError(null);
    } catch (err) {
      console.error('Fetch error:', err);
      if (err.response?.status === 404) {
        setError('Collection not found');
      } else {
        setError(getApiErrorMessage(err, 'Failed to load collection'));
      }
    } finally {
      setLoading(false);
    }
  }, [id]);

  // Fetch prices for all items in one batched call per 100 items
  const fetchPrices = useCallback(async (items) => {
    if (!items || items.length === 0) {
      setItemPrices({});
      setPricesError(null);
      return;
    }

    setLoadingPrices(true);
    setPricesError(null);
    const ids = items.map((item) => item.api_item_id);

    try {
      const chunks = [];
      for (let i = 0; i < ids.length; i += 100) {
        chunks.push(ids.slice(i, i + 100));
      }

      const responses = await Promise.all(chunks.map((chunk) => getPrices(chunk)));
      const prices = {};
      responses.forEach((response) => {
        // Backend returns { prices: { [itemId]: { price, ... } } }.
        // Keep the whole entry so an absent id is distinguishable from a real 0 gp.
        const priceMap = response.data.prices || {};
        Object.keys(priceMap).forEach((id) => {
          prices[id] = priceMap[id];
        });
      });
      setItemPrices(prices);
    } catch (err) {
      console.error('Error fetching prices:', getApiErrorMessage(err));
      setPricesError(getApiErrorMessage(err, 'Could not load prices'));
    } finally {
      setLoadingPrices(false);
    }
  }, []);

  useEffect(() => {
    fetchCollection();
  }, [fetchCollection]);

  // Fetch prices when collection items change
  useEffect(() => {
    if (collection?.items) {
      fetchPrices(collection.items);
    }
  }, [collection?.items, fetchPrices]);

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

  // Whether a price entry exists for an item (absent from the map means unknown).
  const hasPrice = (item) => {
    const entry = itemPrices[item.api_item_id];
    return !!entry && Number.isFinite(entry.price);
  };

  // Get price for an item from cache; null when unknown.
  const getItemPrice = (item) => {
    const entry = itemPrices[item.api_item_id];
    return entry && Number.isFinite(entry.price) ? entry.price : null;
  };

  // Calculate subtotal for an item; null when its price is unknown.
  const getItemSubtotal = (item) => {
    const price = getItemPrice(item);
    return price === null ? null : price * item.quantity;
  };

  // Calculate total cost of all priced items.
  const calculateTotalCost = () => {
    if (!collection?.items) return 0;
    return collection.items.reduce((sum, item) => {
      const sub = getItemSubtotal(item);
      return sub === null ? sum : sum + sub;
    }, 0);
  };

  const pricedCount = collection?.items
    ? collection.items.filter(hasPrice).length
    : 0;
  const totalCount = collection?.items ? collection.items.length : 0;
  const allPriced = totalCount > 0 && pricedCount === totalCount;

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

  if (error && !collection) {
    return (
      <div className="collection-detail-page">
        <div className="error-message" role="alert" aria-live="assertive">{error}</div>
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

      {pricesError && (
        <div className="error-message price-error">
          <span>{pricesError}</span>
          <button
            type="button"
            className="save-btn"
            onClick={() => fetchPrices(collection.items)}
            disabled={loadingPrices}
          >
            Retry
          </button>
        </div>
      )}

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
              {collection.items.map((item, index) => (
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
                    <span className="item-unit-price">
                      {loadingPrices
                        ? 'Loading…'
                        : hasPrice(item)
                        ? `${formatGp(getItemPrice(item), { compact: true })}${getItemPrice(item) > 0 ? ' ea' : ''}`
                        : '—'}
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

                  <span className="item-subtotal">
                    {loadingPrices ? '…' : getItemSubtotal(item) === null ? '—' : formatGp(getItemSubtotal(item), { compact: true })}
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
              ))}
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
                </span>
                <span className="total-value grand-total-value">
                  {loadingPrices ? 'Calculating…' : formatGp(calculateTotalCost())}
                </span>
                {!loadingPrices && !allPriced && totalCount > 0 && (
                  <span className="total-incomplete">{pricedCount} of {totalCount} items priced</span>
                )}
              </div>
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
