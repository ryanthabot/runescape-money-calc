import { useEffect, useId, useState } from 'react';
import { Link } from 'react-router-dom';
import { getItemSources, getApiErrorMessage } from '../api';
import { formatNumber } from '../money';
import { formatTimeAgo } from '../timeAgo';
import Badge from './Badge';
import EmptyState from './EmptyState';
import ErrorState from './ErrorState';
import Money from './Money';
import Section from './Section';
import WikiAttribution from './WikiAttribution';
import WikiLink from './WikiLink';
import { ChevronDownIcon, InboxIcon } from './icons';
import '../styles/ItemSourcesPanel.css';

// "Where it comes from" on the item page (docs/design/direction.md, section
// 6.15): the shops that sell the item and the methods that make it, joined
// from the app's own harvested data, in a Section (the layout's own
// container). One request per item, never on a timer.
//
// Each group lists its first rows and folds the rest behind a "Show n more"
// control, so a long list (every guide that pays out in an item, say) neither
// pushes the calculator below it away nor adds dozens of tab stops.
const MAX_SHOWN_ROWS = 8;

// No answer yet (and the shape a retry has before its own answer lands).
const NO_ANSWER = Object.freeze({ itemId: null, attempt: null, status: 'loading', data: null, error: null });

// The wiki prices most stock in coins and says so with "coins" (or nothing).
// Anything else — RuneCoins, tokkul, chimes — is its own economy and is shown
// in its own unit, never as gp.
function isCoins(currency) {
  const value = String(currency == null ? '' : currency).trim().toLowerCase();
  return value === '' || value === 'coins' || value === 'gp';
}

function StorePrice({ price, currency }) {
  return <Money value={price} unit={isCoins(currency) ? 'gp' : currency} />;
}

// A finite row can carry no number (the wiki gives none): then nothing is
// claimed about the stock.
function stockText(shop) {
  if (shop.stock_infinite) return 'infinite stock';
  if (shop.stock == null) return '';
  return `${formatNumber(shop.stock)} in stock`;
}

function ShopRow({ shop }) {
  const name = shop.shop_page || 'Unknown shop';
  const stock = stockText(shop);
  return (
    <li className="item-sources-row item-sources-shop">
      <span className="item-sources-main">
        {shop.shop_wiki_url ? (
          <WikiLink
            href={shop.shop_wiki_url}
            label={name}
            iconSize={12}
            className="item-sources-link"
          />
        ) : (
          <span className="item-sources-name item-sources-name-plain">{name}</span>
        )}
        {/* The space is the line-break opportunity between a name and its
            stock: outgrowing the row, the stock starts the next line. */}
        {stock && (
          <>
            {' '}
            <span className="item-sources-stock">{stock}</span>
          </>
        )}
      </span>
      <span className="item-sources-figure">
        <StorePrice price={shop.price} currency={shop.currency} />
      </span>
    </li>
  );
}

function MethodRow({ recipe }) {
  // The detail view carries the method's own wiki link; the row only
  // deep-links into the app.
  return (
    <li className="item-sources-row item-sources-method">
      <Link to={`/methods?method=${recipe.id}`} className="item-sources-method-link">
        <span className="item-sources-main">
          <span className="item-sources-name">{recipe.name}</span>
          {recipe.is_yours && (
            <>
              {' '}
              <Badge variant="gold" className="item-sources-yours">your method</Badge>
            </>
          )}
        </span>
        {recipe.quantity != null && (
          <span className="item-sources-figure item-sources-figure-quiet">
            ×{formatNumber(recipe.quantity)}
          </span>
        )}
      </Link>
    </li>
  );
}

// One labelled group: its rows under a label and a column label for the
// figure at the right, and a disclosure when the rows outgrow the fold.
function Group({ id, className, label, columnLabel, rows, moreNoun, renderRow }) {
  const [expanded, setExpanded] = useState(false);
  const hiddenCount = rows.length - MAX_SHOWN_ROWS;
  const shown = expanded ? rows : rows.slice(0, MAX_SHOWN_ROWS);
  const listId = `${id}-list`;

  return (
    <div className={`item-sources-group ${className}`.trim()} role="group" aria-labelledby={`${id}-label`}>
      <div className="item-sources-head">
        <h4 id={`${id}-label`} className="item-sources-group-title">{label}</h4>
        <span className="item-sources-column-label">{columnLabel}</span>
      </div>
      <ul id={listId} className="item-sources-list">
        {shown.map((row, index) => renderRow(row, index))}
      </ul>
      {hiddenCount > 0 && (
        <button
          type="button"
          className="ds-btn ds-btn--sm item-sources-more"
          aria-expanded={expanded}
          aria-controls={listId}
          onClick={() => setExpanded((value) => !value)}
        >
          {expanded ? 'Show fewer' : `Show ${formatNumber(hiddenCount)} more ${moreNoun}`}
          <ChevronDownIcon size={14} className="item-sources-more-icon" />
        </button>
      )}
    </div>
  );
}

function LoadingRows() {
  return (
    <div className="item-sources-loading" role="status">
      <span className="item-sources-sr-only">Loading sources…</span>
      <div className="item-sources-loading-group" aria-hidden="true">
        <span className="skeleton-line item-sources-loading-eyebrow" />
        <span className="item-sources-loading-row">
          <span className="skeleton-line item-sources-loading-name" />
          <span className="skeleton-line item-sources-loading-figure" />
        </span>
        <span className="item-sources-loading-row">
          <span className="skeleton-line item-sources-loading-name" />
          <span className="skeleton-line item-sources-loading-figure" />
        </span>
        <span className="item-sources-loading-row">
          <span className="skeleton-line item-sources-loading-name" />
          <span className="skeleton-line item-sources-loading-figure" />
        </span>
      </div>
    </div>
  );
}

export default function ItemSourcesPanel({ itemId }) {
  const [attempt, setAttempt] = useState(0);
  // One answer per item and attempt, kept but never shown once a newer
  // request exists: a retry reads as loading until its own answer lands, and
  // a slow answer for the item before cannot replace it.
  const [answer, setAnswer] = useState(NO_ANSWER);
  const titleId = useId();

  useEffect(() => {
    if (itemId == null) return undefined;
    let cancelled = false;
    getItemSources(itemId).then(
      (response) => {
        if (cancelled) return;
        setAnswer({ itemId, attempt, status: 'ready', data: response?.data ?? null, error: null });
      },
      (err) => {
        if (cancelled) return;
        setAnswer({
          itemId,
          attempt,
          status: 'error',
          data: null,
          error: getApiErrorMessage(err, 'Unable to load sources.')
        });
      }
    );
    return () => {
      cancelled = true;
    };
  }, [itemId, attempt]);

  if (itemId == null) return null;

  const current = answer.itemId === itemId && answer.attempt === attempt ? answer : NO_ANSWER;
  const data = current.status === 'ready' ? current.data : null;
  const shops = data?.shops || [];
  const recipes = data?.recipes || [];
  const harvestedAge = data?.shops_harvested_at ? formatTimeAgo(data.shops_harvested_at) : '';

  return (
    <section className="item-sources-panel" aria-labelledby={titleId}>
      <Section title={<span id={titleId}>Where it comes from</span>}>
        {current.status === 'loading' && <LoadingRows />}

        {current.status === 'error' && (
          <ErrorState message={current.error} onRetry={() => setAttempt((n) => n + 1)} />
        )}

        {current.status === 'ready' && shops.length === 0 && recipes.length === 0 && (
          <EmptyState icon={InboxIcon} title="No shop or method in the app's data mentions this item yet">
            <p className="item-sources-hint">
              The app learns sources from its wiki harvests. Start one from the{' '}
              <Link to="/shops" className="item-sources-empty-link">Shops</Link>
              {' '}or{' '}
              <Link to="/methods" className="item-sources-empty-link">Methods</Link>
              {' '}page, then reopen this item.
            </p>
          </EmptyState>
        )}

        {current.status === 'ready' && (shops.length > 0 || recipes.length > 0) && (
          <div className="item-sources-body">
            {shops.length > 0 && (
              <Group
                key={`shops-${itemId}`}
                id={`${titleId}-shops`}
                className="item-sources-sold"
                label="Sold by"
                columnLabel="store price (wiki)"
                rows={shops}
                moreNoun={shops.length - MAX_SHOWN_ROWS === 1 ? 'shop' : 'shops'}
                renderRow={(shop, index) => <ShopRow key={`${shop.shop_page}-${index}`} shop={shop} />}
              />
            )}

            {recipes.length > 0 && (
              <Group
                key={`made-${itemId}`}
                id={`${titleId}-made`}
                className="item-sources-made"
                label="Made by"
                columnLabel="per iteration"
                rows={recipes}
                moreNoun={recipes.length - MAX_SHOWN_ROWS === 1 ? 'method' : 'methods'}
                renderRow={(recipe) => <MethodRow key={recipe.id} recipe={recipe} />}
              />
            )}

            <footer className="item-sources-foot">
              <WikiAttribution className="item-sources-attribution" />
              {harvestedAge && (
                <span className="item-sources-harvested">shop prices harvested {harvestedAge}</span>
              )}
            </footer>
          </div>
        )}
      </Section>
    </section>
  );
}
