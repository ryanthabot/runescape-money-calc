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

// Shops shown before the row overflows into a count.
const MAX_SHOP_ROWS = 8;

function ShopRow({ shop }) {
  return (
    <div className="item-sources-row">
      <span className="item-sources-shop">
        <WikiLink href={shop.shop_wiki_url} label={shop.shop_page} className="item-sources-shop-link" showIcon={false} />
      </span>
      <span className="item-sources-price">
        {formatGp(shop.price)}
        <span className="item-sources-kind">store price (wiki)</span>
      </span>
      <span className="item-sources-meta">
        {shop.currency && shop.currency !== 'coins' && (
          <span className="item-sources-currency">{shop.currency}</span>
        )}
        <span>{shop.stock_infinite ? 'infinite stock' : `${shop.stock} in stock`}</span>
      </span>
    </div>
  );
}

function RecipeRow({ recipe }) {
  return (
    <Link to={`/methods?method=${recipe.id}`} className="item-sources-row item-sources-recipe">
      <span className="item-sources-shop">{recipe.name}</span>
      <span className="item-sources-price">×{recipe.quantity}</span>
      <span className="item-sources-meta">
        {recipe.is_yours && <span className="item-sources-yours">your method</span>}
      </span>
    </Link>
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
        setError(getApiErrorMessage(err, 'Unable to load where this item comes from.'));
        setLoading(false);
      });
    return () => { cancelled = true; };
  }, [itemId, reload]);

  if (itemId == null) return null;

  if (loading) {
    return (
      <section className="item-sources-panel" aria-label="Where it comes from">
        <h4 className="item-sources-title">Where it comes from</h4>
        <SkeletonList rows={2} label="Loading where the item comes from" />
      </section>
    );
  }

  if (error) {
    return (
      <section className="item-sources-panel" aria-label="Where it comes from">
        <h4 className="item-sources-title">Where it comes from</h4>
        <div className="error-message">{error}</div>
        <button type="button" className="item-sources-retry" onClick={() => setReload((value) => value + 1)}>
          Retry
        </button>
      </section>
    );
  }

  const shops = data?.shops ?? [];
  const recipes = data?.recipes ?? [];
  const shownShops = shops.slice(0, MAX_SHOP_ROWS);
  const extraShops = shops.length - shownShops.length;

  if (shops.length === 0 && recipes.length === 0) {
    return (
      <section className="item-sources-panel" aria-label="Where it comes from">
        <h4 className="item-sources-title">Where it comes from</h4>
        <EmptyState
          title="No shop or method in the app's data mentions this item yet"
          hint="Sold-by lines and recipes come from the app's own wiki harvests — run in the background as the app stays open."
        />
      </section>
    );
  }

  return (
    <section className="item-sources-panel" aria-label="Where it comes from">
      <h4 className="item-sources-title">Where it comes from</h4>

      {shops.length > 0 && (
        <div className="item-sources-group">
          <p className="item-sources-group-title">Sold by</p>
          {shownShops.map((shop) => (
            <ShopRow key={`${shop.shop_page}-${shop.price}`} shop={shop} />
          ))}
          {extraShops > 0 && <p className="item-sources-more">and {extraShops} more shops</p>}
          <p className="item-sources-caption">
            <WikiAttribution className="item-sources-attribution" />
            {data?.shops_harvested_at ? (
              <span className="item-sources-harvested">harvested {formatTimeAgo(data.shops_harvested_at)}</span>
            ) : null}
          </p>
        </div>
      )}

      {recipes.length > 0 && (
        <div className="item-sources-group">
          <p className="item-sources-group-title">Made by</p>
          {recipes.map((recipe) => (
            <RecipeRow key={recipe.id} recipe={recipe} />
          ))}
        </div>
      )}
    </section>
  );
}
