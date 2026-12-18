import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { searchItems, getSearchItem, createSavedItem, getApiErrorMessage } from '../api';
import { formatGp, formatNumber } from '../money';
import ItemIcon from '../components/ItemIcon';
import LivePricesPanel from '../components/LivePricesPanel';
import WikiLink from '../components/WikiLink';
import WikiAttribution from '../components/WikiAttribution';
import EmptyState from '../components/EmptyState';
import SkeletonList from '../components/SkeletonList';
import { SearchXIcon, SearchIcon, CoinsIcon } from '../components/icons';
import '../styles/Search.css';

function Search() {
  const [searchParams] = useSearchParams();
  const [query, setQuery] = useState('');
  const [results, setResults] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [searched, setSearched] = useState(false);
  const [selectedItem, setSelectedItem] = useState(null);
  const [quantity, setQuantity] = useState(1);
  const [saveSuccess, setSaveSuccess] = useState(null);
  const [saving, setSaving] = useState(false);

  // Deep link: /search?item=<id> selects that item on load (and on refresh).
  // The parameter is handled during render, so the loading state is there on
  // the first render and closing the detail does not reopen it.
  const itemParam = searchParams.get('item');
  const parsedItemId = Number(itemParam);
  const itemParamId =
    itemParam && Number.isInteger(parsedItemId) && parsedItemId > 0 ? parsedItemId : null;
  const [handledItemParam, setHandledItemParam] = useState(undefined);
  if (handledItemParam !== itemParam) {
    setHandledItemParam(itemParam);
    setError(itemParam && itemParamId === null ? 'Item not found.' : null);
  }
  // The item is loading until the answer for this parameter has settled; a
  // different id is loading again on its first render.
  const [resolvedItemParam, setResolvedItemParam] = useState(null);
  const deepLinkLoading = itemParamId !== null && resolvedItemParam !== itemParamId;
  const busy = loading || deepLinkLoading;

  useEffect(() => {
    if (itemParamId === null) return undefined;
    let cancelled = false;
    getSearchItem(itemParamId)
      .then((response) => {
        if (cancelled) return;
        setSelectedItem(response.data);
        setQuery(response.data.name || '');
        setQuantity(1);
        setSaveSuccess(null);
      })
      .catch((err) => {
        if (!cancelled) setError(getApiErrorMessage(err, 'Item not found.'));
      })
      .finally(() => {
        if (!cancelled) setResolvedItemParam(itemParamId);
      });
    return () => { cancelled = true; };
  }, [itemParamId]);

  const handleSearch = async (e) => {
    e.preventDefault();

    if (!query.trim()) {
      setError('Please enter a search term');
      return;
    }

    setLoading(true);
    setError(null);
    setSearched(true);
    setSelectedItem(null);

    try {
      const response = await searchItems(query.trim());
      setResults(response.data.items || []);
    } catch (err) {
      console.error('Search error:', err);
      setError(getApiErrorMessage(err, 'Unable to search items. Please try again.'));
      setResults([]);
    } finally {
      setLoading(false);
    }
  };

  const handleSelectItem = (item) => {
    setSelectedItem(item);
    setQuantity(1);
    setSaveSuccess(null);
  };

  const handleQuantityChange = (e) => {
    const value = parseInt(e.target.value, 10);
    if (!isNaN(value) && value >= 1) {
      setQuantity(value);
    }
  };

  const getPrice = (item) => {
    if (item?.current?.price) {
      return typeof item.current.price === 'number' ? item.current.price : 0;
    }
    return 0;
  };

  const calculateTotal = () => {
    const price = getPrice(selectedItem);
    return price * quantity;
  };

  const handleSaveItem = async () => {
    if (!selectedItem || saving) return;

    setSaving(true);
    setSaveSuccess(null);
    setError(null);

    try {
      await createSavedItem({
        item_name: selectedItem.name,
        api_item_id: selectedItem.id,
        quantity: quantity
      });
      setSaveSuccess('Item saved successfully!');
    } catch (err) {
      console.error('Save error:', err);
      setError(getApiErrorMessage(err, 'Failed to save item. Please try again.'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="search-page">
      <h2 className="page-title">Search Items</h2>
      <WikiAttribution />

      <form onSubmit={handleSearch} className="search-form">
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search for items..."
          className="search-input"
          aria-label="Search items"
        />
        <button type="submit" className="search-button" disabled={busy}>
          {busy ? 'Searching...' : 'Search'}
        </button>
      </form>

      {error && <div className="error-message">{error}</div>}

      {busy && <SkeletonList rows={5} label="Searching items" />}

      <div className="search-content">
        <div className="search-results">
          {!busy && !searched && !error && (
            <EmptyState
              icon={SearchIcon}
              title="Search the Grand Exchange"
              hint="Look up any item by name — you'll get live prices, alch values and a quantity cost calculator."
            />
          )}

          {!busy && searched && results.length === 0 && !error && (
            <EmptyState
              icon={SearchXIcon}
              title={`No items found for "${query}"`}
              hint="Check the spelling or try a broader search term."
            />
          )}

          {!busy && results.length > 0 && (
            <p className="results-meta">
              {results.length} result{results.length === 1 ? '' : 's'} for &ldquo;{query}&rdquo;
            </p>
          )}

          {!busy && results.length > 0 && (
            <ul className="results-list">
              {results.map((item) => (
                <li
                  key={item.id}
                  className={`result-item ${selectedItem?.id === item.id ? 'selected' : ''}`}
                  onClick={() => handleSelectItem(item)}
                >
                  <ItemIcon src={item.icon} name={item.name} className="item-icon" alt={item.name} />
                  <div className="item-info">
                    <span className="item-name">{item.name}</span>
                    <span className="item-price">
                      {formatGp(item.current?.price, { compact: true })}
                    </span>
                  </div>
                  {item.current?.trend && (
                    <span className={`item-trend trend-${item.current.trend}`}>
                      {item.current.trend === 'up' ? '↑' : item.current.trend === 'down' ? '↓' : '→'}
                    </span>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>

        {selectedItem && (
          <div className="item-detail">
            <div className="detail-header">
              <ItemIcon src={selectedItem.icon} name={selectedItem.name} className="detail-icon" alt={selectedItem.name} />
              <div>
                <h3 className="detail-name">{selectedItem.name}</h3>
                <p className="detail-description">{selectedItem.description}</p>
              </div>
            </div>

            <LivePricesPanel itemId={selectedItem.id} />

            <div className="detail-prices">
              <div className="price-row">
                <span className="price-label">Guide price (daily):</span>
                <span className="price-value">{formatGp(selectedItem.current?.price)}</span>
              </div>
              <div className="price-row">
                <span className="price-label">High Alch:</span>
                <span className="price-value">{formatGp(selectedItem.highAlch)}</span>
              </div>
              <div className="price-row">
                <span className="price-label">Low Alch:</span>
                <span className="price-value">{formatGp(selectedItem.lowAlch)}</span>
              </div>
              {selectedItem.buyLimit && (
                <div className="price-row">
                  <span className="price-label">Buy Limit:</span>
                  <span className="price-value">{formatNumber(selectedItem.buyLimit)}</span>
                </div>
              )}
              <div className="price-row">
                <span className="price-label">Members:</span>
                <span className="price-value">{selectedItem.members ? 'Yes' : 'No'}</span>
              </div>
            </div>

            <WikiLink href={selectedItem.wiki_url} />

            <div className="quantity-section">
              <label htmlFor="quantity">Quantity:</label>
              <input
                type="number"
                id="quantity"
                value={quantity}
                onChange={handleQuantityChange}
                min="1"
                className="quantity-input"
              />
            </div>

            <div className="total-section">
              <span className="total-label">Total cost</span>
              <span className="total-value">
                <CoinsIcon size={18} className="total-coin" />
                {formatGp(calculateTotal())}
              </span>
            </div>

            <button
              onClick={handleSaveItem}
              className="save-button"
              disabled={saving}
            >
              {saving ? 'Saving...' : 'Save Item'}
            </button>

            {saveSuccess && <div className="success-message">{saveSuccess}</div>}
          </div>
        )}
      </div>
    </div>
  );
}

export default Search;
