import { useState, useEffect, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { getSavedItems, getSavedGroups, updateSavedItem, deleteSavedItem, getApiErrorMessage } from '../api';
import ConfirmModal from '../components/ConfirmModal';
import EmptyState from '../components/EmptyState';
import ItemName from '../components/ItemName';
import SkeletonList from '../components/SkeletonList';
import { StarIcon } from '../components/icons';
import '../styles/SavedItems.css';

function SavedItems() {
  const navigate = useNavigate();
  const [items, setItems] = useState([]);
  const [groups, setGroups] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [editingItem, setEditingItem] = useState(null);
  const [newGroupName, setNewGroupName] = useState('');
  const [filterGroup, setFilterGroup] = useState('all');
  const [deleteConfirm, setDeleteConfirm] = useState(null);

  const fetchItems = useCallback(async () => {
    try {
      setLoading(true);
      const [itemsRes, groupsRes] = await Promise.all([
        getSavedItems(),
        getSavedGroups()
      ]);
      setItems(itemsRes.data.items || []);
      setGroups(groupsRes.data.groups || []);
      setError(null);
    } catch (err) {
      console.error('Fetch error:', err);
      setError(getApiErrorMessage(err, 'Failed to load saved items'));
    } finally {
      setLoading(false);
    }
  }, []);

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
          <button className="export-button" onClick={handleExport}>
            Export Items
          </button>
        )}
      </div>

      {error && <div className="error-message">{error}</div>}

      {items.length === 0 ? (
        <EmptyState
          icon={StarIcon}
          title="No saved items yet"
          hint="Search the Grand Exchange and save items to price them side by side."
          actionLabel="Search items"
          onAction={() => navigate('/search')}
        />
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
