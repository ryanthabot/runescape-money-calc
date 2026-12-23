import { useState, useEffect, useCallback } from 'react';
import { getFrequentItems, togglePin, deleteFrequentItem, getApiErrorMessage } from '../api';
import { formatDateTime } from '../dateTime';
import ConfirmModal from '../components/ConfirmModal';
import EmptyState from '../components/EmptyState';
import ItemName from '../components/ItemName';
import SkeletonList from '../components/SkeletonList';
import { ClockIcon, PinIcon } from '../components/icons';
import '../styles/FrequentItems.css';

function FrequentItems() {
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  // The page's own load failure (the banner with the Retry) is kept apart
  // from mutation feedback: a Retry re-runs the load, which is not what a
  // failed pin or delete wants to offer.
  const [loadError, setLoadError] = useState(null);
  const [error, setError] = useState(null);
  const [deleteConfirm, setDeleteConfirm] = useState(null);

  const fetchItems = useCallback(async () => {
    try {
      setLoading(true);
      const response = await getFrequentItems();
      setItems(response.data.items || []);
      setLoadError(null);
    } catch (err) {
      console.error('Fetch error:', err);
      setLoadError(getApiErrorMessage(err, 'Failed to load frequent items'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchItems();
  }, [fetchItems]);

  const handlePin = async (id, currentPinned) => {
    setError(null);
    try {
      await togglePin(id, !currentPinned);
      setItems(items.map(item =>
        item.id === id ? { ...item, is_pinned: !currentPinned } : item
      ).sort((a, b) => {
        // Sort: pinned first, then by last_searched
        if (a.is_pinned && !b.is_pinned) return -1;
        if (!a.is_pinned && b.is_pinned) return 1;
        return new Date(b.last_searched) - new Date(a.last_searched);
      }));
    } catch (err) {
      console.error('Pin error:', err);
      setError(getApiErrorMessage(err, 'Failed to update item'));
    }
  };

  const handleDelete = async (id) => {
    setError(null);
    try {
      await deleteFrequentItem(id);
      setItems(items.filter(item => item.id !== id));
      setDeleteConfirm(null);
    } catch (err) {
      console.error('Delete error:', err);
      setError(getApiErrorMessage(err, 'Failed to delete item'));
    }
  };

  if (loading) {
    return (
      <div className="frequent-items-page">
        <h2 className="page-title">Frequent Items</h2>
        <SkeletonList rows={5} label="Loading frequent items" />
      </div>
    );
  }

  return (
    <div className="frequent-items-page">
      <h2 className="page-title">Frequent Items</h2>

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

      {items.length === 0 ? (
        // A failed load is not an empty list: the error banner stands in for
        // what is unknown, never the empty state's "none yet".
        !loadError && (
          <EmptyState
            icon={ClockIcon}
            title="No frequently searched items yet"
            hint="Every item you look up gets tracked here so you can jump back to it."
          />
        )
      ) : (
        <ul className="frequent-items-list">
          {items.map(item => (
            <li key={item.id} className={`frequent-item ${item.is_pinned ? 'pinned' : ''}`}>
              <div className="item-info">
                <div className="item-header">
                  {item.is_pinned && (
                    <span className="pin-indicator" title="Pinned">
                      <PinIcon size={14} />
                    </span>
                  )}
                  <ItemName className="item-name" name={item.item_name} wikiUrl={item.wiki_url} />
                </div>
                <span className="item-meta">
                  Last searched: {formatDateTime(item.last_searched)}
                </span>
                <span className="item-meta">
                  Search count: {item.search_count}
                </span>
              </div>

              <div className="item-actions">
                <button
                  className={`pin-btn ${item.is_pinned ? 'unpinned' : ''}`}
                  onClick={() => handlePin(item.id, item.is_pinned)}
                  aria-label={item.is_pinned ? `Unpin ${item.item_name}` : `Pin ${item.item_name}`}
                >
                  {item.is_pinned ? 'Unpin' : 'Pin'}
                </button>

                <button
                  className="delete-btn"
                  onClick={() => setDeleteConfirm(item.id)}
                  aria-label={`Delete ${item.item_name} from frequent items`}
                >
                  Delete
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}

      {deleteConfirm !== null && (
        <ConfirmModal
          title="Remove from frequent items?"
          message="The item drops off this list. Searching for it again will re-add it."
          confirmLabel="Remove"
          onConfirm={() => handleDelete(deleteConfirm)}
          onCancel={() => setDeleteConfirm(null)}
        />
      )}
    </div>
  );
}

export default FrequentItems;
