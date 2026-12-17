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

export default function DirectionB({ screen }) {
  if (screen === 'home') {
    return (
      <div className="mockup mockup-b">
        <div className="mockup-page-head">
          <h2 className="page-title">Market</h2>
          <p className="mockup-sub">Live Grand Exchange prices · sample data</p>
        </div>
        <div className="b-hero-card">
          <CoinsIcon size={28} />
          <div>
            <div className="b-hero-label">Portfolio value (sample)</div>
            <div className="b-hero-value">{formatGp(SAMPLE_ITEMS.reduce((s, i) => s + i.price, 0))} gp</div>
          </div>
        </div>
        <div className="b-card-grid">
          {SAMPLE_ITEMS.map((item) => (
            <div key={item.id} className="b-card">
              <div className="b-card-head">
                <ItemIcon src={item.icon} name={item.name} className="item-icon" alt={item.name} />
                <span className="b-card-name">{item.name}</span>
              </div>
              <div className="b-card-price">{item.price.toLocaleString()} gp</div>
              <div className={`b-card-trend ${trendClass(item.trend)}`}>{item.trend} · vol {item.volume.toLocaleString()}</div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (screen === 'item') {
    return (
      <div className="mockup mockup-b">
        <div className="mockup-page-head">
          <h2 className="page-title">{SAMPLE_ITEM.name}</h2>
          <p className="mockup-sub">Item page · sample data</p>
        </div>
        <div className="b-item-hero">
          <ItemIcon src={SAMPLE_ITEM.icon} name={SAMPLE_ITEM.name} className="detail-icon" alt={SAMPLE_ITEM.name} />
          <div>
            <h3 className="detail-name">{SAMPLE_ITEM.name}</h3>
            <p className="detail-description">A popular one-handed melee weapon.</p>
            <div className="b-hero-value">{SAMPLE_ITEM.price.toLocaleString()} gp</div>
          </div>
        </div>
        <div className="b-card-grid b-stat-grid">
          <div className="b-card"><span>High alch</span><strong>{SAMPLE_ITEM.highAlch.toLocaleString()} gp</strong></div>
          <div className="b-card"><span>Buy limit</span><strong>{SAMPLE_ITEM.buyLimit}</strong></div>
          <div className="b-card"><span>Members</span><strong>{SAMPLE_ITEM.members ? 'Yes' : 'No'}</strong></div>
          <div className="b-card"><span>Trend</span><strong className={trendClass(SAMPLE_ITEM.trend)}>{SAMPLE_ITEM.trend}</strong></div>
        </div>
        <div className="b-card b-chart-card">
          <h3 className="a-card-title">Price history</h3>
          <div className="a-chart-placeholder">Chart (1W / 1M / 3M / 1Y / All)</div>
        </div>
        <div className="b-card">
          <h3 className="a-card-title">Related methods</h3>
          <ul className="a-related">
            {SAMPLE_METHODS.slice(0, 3).map((m) => (
              <li key={m.id}>{m.name} <span className="profit-hour">{formatGp(m.profitPerHour)} gp/hr</span></li>
            ))}
          </ul>
        </div>
      </div>
    );
  }

  if (screen === 'methods') {
    return (
      <div className="mockup mockup-b">
        <div className="mockup-page-head">
          <h2 className="page-title">Methods</h2>
          <p className="mockup-sub">Ranked money-making methods · sample data</p>
        </div>
        <div className="b-card-grid">
          {SAMPLE_METHODS.map((m) => (
            <div key={m.id} className="b-card b-method-card">
              <div className="b-method-name">{m.name}</div>
              <div className="b-method-meta">{m.skill} · lvl {m.level} · {m.source}</div>
              <div className="b-method-profit">{formatGp(m.profitPerHour)} gp/hr</div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (screen === 'portfolio') {
    const total = SAMPLE_PORTFOLIO.reduce((s, h) => s + (h.currentPrice - h.buyPrice) * h.qty, 0);
    const tax = SAMPLE_PORTFOLIO.reduce((s, h) => s + (h.taxable ? Math.floor(h.currentPrice * TAX_RATE) * h.qty : 0), 0);
    return (
      <div className="mockup mockup-b">
        <div className="mockup-page-head">
          <h2 className="page-title">Portfolio</h2>
          <p className="mockup-sub">Holdings · sample data</p>
        </div>
        <div className="b-card-grid b-stat-grid">
          <div className="b-card"><span>Unrealised P&amp;L</span><strong className="trend-positive">{formatGp(total)} gp</strong></div>
          <div className="b-card"><span>Est. GE tax</span><strong className="trend-negative">{formatGp(tax)} gp</strong></div>
          <div className="b-card"><span>Holdings</span><strong>{SAMPLE_PORTFOLIO.length}</strong></div>
        </div>
        <div className="b-card-grid">
          {SAMPLE_PORTFOLIO.map((h) => {
            const pl = (h.currentPrice - h.buyPrice) * h.qty;
            return (
              <div key={h.id} className="b-card">
                <div className="b-card-name">{h.name}</div>
                <div className="b-card-meta">qty {h.qty.toLocaleString()}</div>
                <div className="b-card-price">{h.currentPrice.toLocaleString()} gp</div>
                <div className={`b-card-trend ${pl >= 0 ? 'trend-positive' : 'trend-negative'}`}>
                  P&amp;L {formatGp(pl)} gp
                </div>
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  return <EmptyState title="Unknown screen" />;
}
