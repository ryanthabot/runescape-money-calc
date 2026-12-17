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

export default function DirectionA({ screen }) {
  if (screen === 'home') {
    const gainers = SAMPLE_ITEMS.filter((i) => i.trend === 'up').length;
    const losers = SAMPLE_ITEMS.filter((i) => i.trend === 'down').length;
    return (
      <div className="mockup mockup-a">
        <div className="mockup-page-head">
          <h2 className="page-title">Market</h2>
          <p className="mockup-sub">Live Grand Exchange prices · sample data</p>
        </div>
        <div className="a-metrics">
          <div className="a-metric"><span className="a-metric-label">Tracked items</span><span className="a-metric-value">{SAMPLE_ITEMS.length}</span></div>
          <div className="a-metric"><span className="a-metric-label">Gainers</span><span className="a-metric-value trend-positive">{gainers}</span></div>
          <div className="a-metric"><span className="a-metric-label">Losers</span><span className="a-metric-value trend-negative">{losers}</span></div>
          <div className="a-metric"><span className="a-metric-label">Total value</span><span className="a-metric-value">{formatGp(SAMPLE_ITEMS.reduce((s, i) => s + i.price, 0))} gp</span></div>
        </div>
        <div className="a-card">
          <table className="a-table">
            <thead>
              <tr>
                <th>Item</th><th className="num">Price</th><th className="num">Volume</th><th>Trend</th><th className="num">High alch</th>
              </tr>
            </thead>
            <tbody>
              {SAMPLE_ITEMS.map((item) => (
                <tr key={item.id}>
                  <td className="a-item-cell">
                    <ItemIcon src={item.icon} name={item.name} className="item-icon" alt={item.name} />
                    <span>{item.name}</span>
                  </td>
                  <td className="num">{item.price.toLocaleString()} gp</td>
                  <td className="num">{item.volume.toLocaleString()}</td>
                  <td className={trendClass(item.trend)}>{item.trend}</td>
                  <td className="num">{item.highAlch.toLocaleString()} gp</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  if (screen === 'item') {
    return (
      <div className="mockup mockup-a">
        <div className="mockup-page-head">
          <h2 className="page-title">{SAMPLE_ITEM.name}</h2>
          <p className="mockup-sub">Item page · sample data</p>
        </div>
        <div className="a-two-col">
          <div className="a-card a-item-summary">
            <div className="a-item-hero">
              <ItemIcon src={SAMPLE_ITEM.icon} name={SAMPLE_ITEM.name} className="detail-icon" alt={SAMPLE_ITEM.name} />
              <div>
                <h3 className="detail-name">{SAMPLE_ITEM.name}</h3>
                <p className="detail-description">A popular one-handed melee weapon.</p>
              </div>
            </div>
            <div className="a-stat-grid">
              <div><span>Current price</span><strong>{SAMPLE_ITEM.price.toLocaleString()} gp</strong></div>
              <div><span>High alch</span><strong>{SAMPLE_ITEM.highAlch.toLocaleString()} gp</strong></div>
              <div><span>Buy limit</span><strong>{SAMPLE_ITEM.buyLimit}</strong></div>
              <div><span>Members</span><strong>{SAMPLE_ITEM.members ? 'Yes' : 'No'}</strong></div>
            </div>
          </div>
          <div className="a-card a-chart-card">
            <h3 className="a-card-title">Price history</h3>
            <div className="a-chart-placeholder">Chart (1W / 1M / 3M / 1Y / All)</div>
            <h3 className="a-card-title">Related methods</h3>
            <ul className="a-related">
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
      <div className="mockup mockup-a">
        <div className="mockup-page-head">
          <h2 className="page-title">Methods</h2>
          <p className="mockup-sub">Ranked money-making methods · sample data</p>
        </div>
        <div className="a-card">
          <table className="a-table">
            <thead>
              <tr>
                <th>Method</th><th>Skill</th><th className="num">Level</th><th className="num">Profit/hr</th><th>Source</th>
              </tr>
            </thead>
            <tbody>
              {SAMPLE_METHODS.map((m) => (
                <tr key={m.id}>
                  <td>{m.name}</td>
                  <td>{m.skill}</td>
                  <td className="num">{m.level}</td>
                  <td className="num profit-hour">{formatGp(m.profitPerHour)} gp</td>
                  <td><span className="a-chip">{m.source}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  if (screen === 'portfolio') {
    const total = SAMPLE_PORTFOLIO.reduce((s, h) => s + (h.currentPrice - h.buyPrice) * h.qty, 0);
    const tax = SAMPLE_PORTFOLIO.reduce((s, h) => s + (h.taxable ? Math.floor(h.currentPrice * TAX_RATE) * h.qty : 0), 0);
    return (
      <div className="mockup mockup-a">
        <div className="mockup-page-head">
          <h2 className="page-title">Portfolio</h2>
          <p className="mockup-sub">Holdings · sample data</p>
        </div>
        <div className="a-metrics">
          <div className="a-metric"><span className="a-metric-label">Unrealised P&amp;L</span><span className="a-metric-value trend-positive">{formatGp(total)} gp</span></div>
          <div className="a-metric"><span className="a-metric-label">Est. GE tax on sale</span><span className="a-metric-value trend-negative">{formatGp(tax)} gp</span></div>
          <div className="a-metric"><span className="a-metric-label">Holdings</span><span className="a-metric-value">{SAMPLE_PORTFOLIO.length}</span></div>
        </div>
        <div className="a-card">
          <table className="a-table">
            <thead>
              <tr>
                <th>Item</th><th className="num">Qty</th><th className="num">Buy</th><th className="num">Now</th><th className="num">P&amp;L</th>
              </tr>
            </thead>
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
    );
  }

  return <EmptyState title="Unknown screen" />;
}
