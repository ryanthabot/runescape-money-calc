import React from 'react';
import ItemIcon from '../../components/ItemIcon';
import EmptyState from '../../components/EmptyState';
import { TrendIcon, CoinsIcon } from '../../components/icons';
import {
  SAMPLE_ITEMS, SAMPLE_ITEM, SAMPLE_METHODS, SAMPLE_PORTFOLIO, TAX_RATE, formatGp,
} from '../sampleData';
import '../../styles/Mockups.css';

function trendClass(t) {
  return t === 'up' ? 'trend-positive' : t === 'down' ? 'trend-negative' : 'trend-neutral';
}

export default function DirectionC({ screen }) {
  if (screen === 'home') {
    return (
      <div className="mockup mockup-c">
        <div className="mockup-page-head">
          <h2 className="page-title">Market</h2>
          <p className="mockup-sub">Live Grand Exchange prices · sample data</p>
        </div>
        <div className="c-grid">
          <div className="c-panel c-panel-wide">
            <h3 className="a-card-title">Top movers</h3>
            <table className="a-table">
              <thead><tr><th>Item</th><th className="num">Price</th><th>Trend</th></tr></thead>
              <tbody>
                {SAMPLE_ITEMS.slice(0, 5).map((item) => (
                  <tr key={item.id}>
                    <td className="a-item-cell"><ItemIcon src={item.icon} name={item.name} className="item-icon" alt={item.name} /><span>{item.name}</span></td>
                    <td className="num">{item.price.toLocaleString()} gp</td>
                    <td className={trendClass(item.trend)}>{item.trend}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="c-panel">
            <h3 className="a-card-title">Watchlist</h3>
            <ul className="c-list">
              {SAMPLE_ITEMS.slice(5).map((item) => (
                <li key={item.id}>{item.name} <span className="profit-hour">{item.price.toLocaleString()} gp</span></li>
              ))}
            </ul>
          </div>
          <div className="c-panel">
            <h3 className="a-card-title">Market summary</h3>
            <div className="c-stat"><span>Tracked</span><strong>{SAMPLE_ITEMS.length}</strong></div>
            <div className="c-stat"><span>Gainers</span><strong className="trend-positive">{SAMPLE_ITEMS.filter(i=>i.trend==='up').length}</strong></div>
            <div className="c-stat"><span>Losers</span><strong className="trend-negative">{SAMPLE_ITEMS.filter(i=>i.trend==='down').length}</strong></div>
          </div>
        </div>
      </div>
    );
  }

  if (screen === 'item') {
    return (
      <div className="mockup mockup-c">
        <div className="mockup-page-head">
          <h2 className="page-title">{SAMPLE_ITEM.name}</h2>
          <p className="mockup-sub">Item page · sample data</p>
        </div>
        <div className="c-grid">
          <div className="c-panel c-panel-wide">
            <div className="a-item-hero">
              <ItemIcon src={SAMPLE_ITEM.icon} name={SAMPLE_ITEM.name} className="detail-icon" alt={SAMPLE_ITEM.name} />
              <div>
                <h3 className="detail-name">{SAMPLE_ITEM.name}</h3>
                <p className="detail-description">A popular one-handed melee weapon.</p>
                <div className="b-hero-value">{SAMPLE_ITEM.price.toLocaleString()} gp</div>
              </div>
            </div>
            <div className="a-chart-placeholder">Chart (1W / 1M / 3M / 1Y / All)</div>
          </div>
          <div className="c-panel">
            <h3 className="a-card-title">Stats</h3>
            <div className="c-stat"><span>High alch</span><strong>{SAMPLE_ITEM.highAlch.toLocaleString()} gp</strong></div>
            <div className="c-stat"><span>Buy limit</span><strong>{SAMPLE_ITEM.buyLimit}</strong></div>
            <div className="c-stat"><span>Members</span><strong>{SAMPLE_ITEM.members ? 'Yes' : 'No'}</strong></div>
          </div>
          <div className="c-panel">
            <h3 className="a-card-title">Related methods</h3>
            <ul className="c-list">
              {SAMPLE_METHODS.slice(0, 3).map((m) => (
                <li key={m.id}>{m.name} <span className="profit-hour">{formatGp(m.profitPerHour)} gp/hr</span></li>
              ))}
            </ul>
          </div>
        </div>
      </div>
    );
  }

  if (screen === 'methods') {
    return (
      <div className="mockup mockup-c">
        <div className="mockup-page-head">
          <h2 className="page-title">Methods</h2>
          <p className="mockup-sub">Ranked money-making methods · sample data</p>
        </div>
        <div className="c-grid">
          <div className="c-panel">
            <h3 className="a-card-title">Filters</h3>
            <ul className="c-list">
              <li>All sources</li>
              <li>Wiki</li>
              <li>Built-in</li>
              <li>Mine</li>
            </ul>
          </div>
          <div className="c-panel c-panel-wide">
            <table className="a-table">
              <thead><tr><th>Method</th><th>Skill</th><th className="num">Profit/hr</th></tr></thead>
              <tbody>
                {SAMPLE_METHODS.map((m) => (
                  <tr key={m.id}>
                    <td>{m.name}</td>
                    <td>{m.skill} (lvl {m.level})</td>
                    <td className="num profit-hour">{formatGp(m.profitPerHour)} gp</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    );
  }

  if (screen === 'portfolio') {
    const total = SAMPLE_PORTFOLIO.reduce((s, h) => s + (h.currentPrice - h.buyPrice) * h.qty, 0);
    const tax = SAMPLE_PORTFOLIO.reduce((s, h) => s + (h.taxable ? Math.floor(h.currentPrice * TAX_RATE) * h.qty : 0), 0);
    return (
      <div className="mockup mockup-c">
        <div className="mockup-page-head">
          <h2 className="page-title">Portfolio</h2>
          <p className="mockup-sub">Holdings · sample data</p>
        </div>
        <div className="c-grid">
          <div className="c-panel">
            <h3 className="a-card-title">Summary</h3>
            <div className="c-stat"><span>Unrealised P&amp;L</span><strong className="trend-positive">{formatGp(total)} gp</strong></div>
            <div className="c-stat"><span>Est. GE tax</span><strong className="trend-negative">{formatGp(tax)} gp</strong></div>
            <div className="c-stat"><span>Holdings</span><strong>{SAMPLE_PORTFOLIO.length}</strong></div>
          </div>
          <div className="c-panel c-panel-wide">
            <table className="a-table">
              <thead><tr><th>Item</th><th className="num">Qty</th><th className="num">Buy</th><th className="num">Now</th><th className="num">P&amp;L</th></tr></thead>
              <tbody>
                {SAMPLE_PORTFOLIO.map((h) => {
                  const pl = (h.currentPrice - h.buyPrice) * h.qty;
                  return (
                    <tr key={h.id}>
                      <td>{h.name}</td>
                      <td className="num">{h.qty.toLocaleString()}</td>
                      <td className="num">{h.buyPrice.toLocaleString()} gp</td>
                      <td className="num">{h.currentPrice.toLocaleString()} gp</td>
                      <td className={`num ${pl >= 0 ? 'trend-positive' : 'trend-negative'}`}>{formatGp(pl)} gp</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    );
  }

  return <EmptyState title="Unknown screen" />;
}
