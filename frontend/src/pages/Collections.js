import { useState, useEffect, useCallback } from 'react';
import { Link } from 'react-router-dom';
import { getCollections, createCollection, deleteCollection, getApiErrorMessage } from '../api';
import ConfirmModal from '../components/ConfirmModal';
import EmptyState from '../components/EmptyState';
import SkeletonList from '../components/SkeletonList';
import { FolderIcon } from '../components/icons';
import '../styles/Collections.css';

function Collections() {
  const [collections, setCollections] = useState([]);
  const [loading, setLoading] = useState(true);
  // The page's own load failure (the banner with the Retry) is kept apart
  // from mutation feedback: a Retry re-runs the load, which is not what a
  // failed create or delete wants to offer.
  const [loadError, setLoadError] = useState(null);
  const [error, setError] = useState(null);
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [newCollectionName, setNewCollectionName] = useState('');
  const [creating, setCreating] = useState(false);
  const [deleteConfirm, setDeleteConfirm] = useState(null);

  const fetchCollections = useCallback(async () => {
    try {
      setLoading(true);
      const response = await getCollections();
      setCollections(response.data.collections || []);
      setLoadError(null);
    } catch (err) {
      console.error('Fetch error:', err);
      setLoadError(getApiErrorMessage(err, 'Failed to load collections'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchCollections();
  }, [fetchCollections]);

  const handleCreate = async (e) => {
    e.preventDefault();

    if (!newCollectionName.trim()) {
      setError('Collection name is required');
      return;
    }

    if (creating) return;

    try {
      setCreating(true);
      setError(null);
      const response = await createCollection({
        collection_name: newCollectionName.trim()
      });
      setCollections([response.data.collection, ...collections]);
      setNewCollectionName('');
      setShowCreateForm(false);
    } catch (err) {
      console.error('Create error:', err);
      setError(getApiErrorMessage(err, 'Failed to create collection'));
    } finally {
      setCreating(false);
    }
  };

  const handleDelete = async (id) => {
    setError(null);
    try {
      await deleteCollection(id);
      setCollections(collections.filter(c => c.id !== id));
      setDeleteConfirm(null);
    } catch (err) {
      console.error('Delete error:', err);
      setError(getApiErrorMessage(err, 'Failed to delete collection'));
    }
  };

  if (loading) {
    return (
      <div className="collections-page">
        <h2 className="page-title">Collections</h2>
        <SkeletonList rows={4} label="Loading collections" />
      </div>
    );
  }

  return (
    <div className="collections-page">
      <div className="page-header">
        <h2 className="page-title">Collections</h2>
        {!showCreateForm && (
          <button
            className="create-button"
            onClick={() => setShowCreateForm(true)}
          >
            Create Collection
          </button>
        )}
      </div>

      {loadError && (
        <div className="error-message" role="alert" aria-live="assertive">
          <span>{loadError}</span>
          <button
            type="button"
            className="ds-btn ds-btn--sm"
            onClick={() => fetchCollections()}
          >
            Retry
          </button>
        </div>
      )}

      {error && <div className="error-message" role="alert" aria-live="assertive">{error}</div>}

      {showCreateForm && (
        <form onSubmit={handleCreate} className="create-form">
          <input
            type="text"
            value={newCollectionName}
            onChange={(e) => setNewCollectionName(e.target.value)}
            placeholder="Collection name"
            className="create-input"
            autoFocus
          />
          <div className="form-actions">
            <button
              type="submit"
              className="submit-btn"
              disabled={creating}
            >
              {creating ? 'Creating...' : 'Create'}
            </button>
            <button
              type="button"
              className="cancel-btn"
              onClick={() => {
                setShowCreateForm(false);
                setNewCollectionName('');
              }}
            >
              Cancel
            </button>
          </div>
        </form>
      )}

      {collections.length === 0 ? (
        // A failed load is not an empty list: the error banner stands in for
        // what is unknown, never the empty state's "none yet".
        !loadError && (
          <EmptyState
            icon={FolderIcon}
            title="No collections yet"
            hint="Create a collection to group items together — a gear set, a quest kit — and total the cost in one figure."
            actionLabel="Create Collection"
            onAction={() => setShowCreateForm(true)}
          />
        )
      ) : (
        <ul className="collections-list">
          {collections.map(collection => (
            <li key={collection.id} className="collection-item">
              <Link to={`/collections/${collection.id}`} className="collection-link">
                <span className="collection-plate" aria-hidden="true">
                  <FolderIcon size={22} />
                </span>
                <div className="collection-info">
                  <h3 className="collection-name">{collection.collection_name}</h3>
                  {collection.notes && (
                    <p className="collection-notes">{collection.notes}</p>
                  )}
                </div>
              </Link>

              <div className="collection-count" aria-label={`${collection.item_count} items`}>
                <span className="collection-count-value">{collection.item_count}</span>
                <span className="collection-count-label">
                  {collection.item_count !== 1 ? 'items' : 'item'}
                </span>
              </div>

              <div className="collection-actions">
                <button
                  className="delete-btn"
                  onClick={(e) => {
                    e.preventDefault();
                    setDeleteConfirm(collection.id);
                  }}
                  aria-label={`Delete collection ${collection.collection_name}`}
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
          title="Delete collection?"
          message="This permanently deletes the collection and every item in it. This can't be undone."
          confirmLabel="Delete collection"
          onConfirm={() => handleDelete(deleteConfirm)}
          onCancel={() => setDeleteConfirm(null)}
        />
      )}
    </div>
  );
}

export default Collections;
