import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { getItemSources, getApiErrorMessage } from '../api';
import { formatGp } from '../money';
import { formatTimeAgo } from '../timeAgo';
import EmptyState from './EmptyState';
import SkeletonList from './SkeletonList';
import WikiAttribution from './WikiAttribution';
import WikiLink from './WikiLink';
import '../styles/ItemSourcesPanel.css';

// "Where it comes from" on the item page: the shops that sell the item and
// the methods that make it, joined from the app's own harvested data. One
// request per item, never on a timer.
const MAX_SHOWN_SHOPS = 8;

function ShopRow({ shop }) {
  const currency = shop.currency && shop.currency !== 'coins' ? shop.currency : null;
  return (
    <li className="item-sources-shop">
      <span className="item-sources-shop-name">
        {shop.shop_wiki_url ? (
          <WikiLink href={shop.shop_wiki_url} label={shop.shop_page} showIcon={false} />
        ) : (
          shop.shop_page
        )}
      </span>
      <span className="item-sources-shop-price">
        {formatGp(shop.price)} <span className="item-sources-price-kind">store price (wiki)</span>
      </span>
      {currency && <span className="item-sources-shop-currency">{currency}</span>}
      <span className="item-sources-shop-stock">
        {shop.stock_infinite ? 'infinite stock' : `${shop.stock} in stock`}
      </span>
    </li>
  );
}

function MethodRow({ recipe }) {
  return (
    <li className="item-sources-method">
      {/* The detail view carries the method's own wiki link; the row only
          deep-links into the app. */}
      <Link to={`/methods?method=${recipe.id}`} className="item-sources-method-link">
        <span className="item-sources-method-name">{recipe.name}</span>
        {recipe.quantity != null && (
          <span className="item-sources-method-qty">×{recipe.quantity}</span>
        )}
        {recipe.is_yours && <span className="item-sources-yours">your method</span>}
      </Link>
    </li>
  );
}

export default function ItemSourcesPanel({ itemId }) {
  const [loading, setLoading] = useState(true);
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    if (itemId == null) return undefined;
    let cancelled = false;
    setLoading(true);
    setError(null);
    setData(null);
    Promise.resolve()
      .then(() => getItemSources(itemId))
      .then((response) => {
        if (cancelled) return;
        setData(response?.data ?? null);
        setLoading(false);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(getApiErrorMessage(err, 'Unable to load sources.'));
        setLoading(false);
      });
    return () => { cancelled = true; };
  }, [itemId, reload]);

  if (itemId == null) return null;

  if (loading) {
    return (
      <section className="item-sources-panel" aria-label="Where it comes from">
        <h4 className="item-sources-title">Where it comes from</h4>
        <p className="item-sources-loading">Loading sources…</p>
        <SkeletonList rows={2} label="Loading sources" />
      </section>
    );
  }

  if (error) {
    return (
      <section className="item-sources-panel" aria-label="Where it comes from">
        <h4 className="item-sources-title">Where it comes from</h4>
        <div className="error-message">{error}</div>
        <button
          type="button"
          className="item-sources-retry"
          onClick={() => setReload((value) => value + 1)}
        >
          Retry
        </button>
      </section>
    );
  }

  const shops = data?.shops || [];
  const recipes = data?.recipes || [];
  const hiddenShops = Math.max(shops.length - MAX_SHOWN_SHOPS, 0);
  const harvestedAge = data?.shops_harvested_at ? formatTimeAgo(data.shops_harvested_at) : '';

  if (shops.length === 0 && recipes.length === 0) {
    return (
      <section className="item-sources-panel" aria-label="Where it comes from">
        <h4 className="item-sources-title">Where it comes from</h4>
        <EmptyState
          title="No shop or method in the app's data mentions this item yet"
          hint="The app learns sources from its wiki harvests — start one from the Shops or Methods page and reopen this item."
        />
      </section>
    );
  }

  return (
    <section className="item-sources-panel" aria-label="Where it comes from">
      <h4 className="item-sources-title">Where it comes from</h4>

      {shops.length > 0 && (
        <div className="item-sources-group item-sources-sold">
          <h5 className="item-sources-group-title">Sold by</h5>
          <ul className="item-sources-list">
            {shops.slice(0, MAX_SHOWN_SHOPS).map((shop, index) => (
              <ShopRow key={`${shop.shop_page}-${index}`} shop={shop} />
            ))}
          </ul>
          {hiddenShops > 0 && (
            <p className="item-sources-more">and {hiddenShops} more shops</p>
          )}
        </div>
      )}

      {recipes.length > 0 && (
        <div className="item-sources-group item-sources-made">
          <h5 className="item-sources-group-title">Made by</h5>
          <ul className="item-sources-list">
            {recipes.map((recipe) => (
              <MethodRow key={recipe.id} recipe={recipe} />
            ))}
          </ul>
        </div>
      )}

      <div className="item-sources-caption">
        <WikiAttribution />
        {harvestedAge && (
          <span className="item-sources-harvested">harvested {harvestedAge}</span>
        )}
      </div>
    </section>
  );
}
