import React from 'react';
import { Link, useParams, Navigate } from 'react-router-dom';
import DirectionA from './directions/DirectionA';
import DirectionB from './directions/DirectionB';
import DirectionC from './directions/DirectionC';
import { DIRECTIONS, SCREENS } from './sampleData';
import '../styles/Mockups.css';

const DIRECTION_COMPONENTS = { a: DirectionA, b: DirectionB, c: DirectionC };

export default function Mockups() {
  const { direction, screen } = useParams();
  const dir = (direction || 'a').toLowerCase();
  const scr = (screen || 'home').toLowerCase();

  if (!direction || !screen) {
    return <Navigate to={`/mockups/${dir}/${scr}`} replace />;
  }
  if (!DIRECTION_COMPONENTS[dir]) {
    return <Navigate to="/mockups/a/home" replace />;
  }
  if (!SCREENS.find((s) => s.id === scr)) {
    return <Navigate to={`/mockups/${dir}/home`} replace />;
  }

  const DirectionComponent = DIRECTION_COMPONENTS[dir];

  return (
    <div className="mockups-shell">
      <div className="mockups-banner">
        <strong>Design mockups</strong> — dev only. Pick a direction and a screen; theme toggle is in the sidebar.
      </div>
      <div className="mockups-switchers">
        <div className="mockups-switcher">
          <span className="mockups-switcher-label">Direction</span>
          {DIRECTIONS.map((d) => (
            <Link
              key={d.id}
              to={`/mockups/${d.id}/${scr}`}
              className={`mockups-pill${dir === d.id ? ' active' : ''}`}
            >
              {d.label}
            </Link>
          ))}
        </div>
        <div className="mockups-switcher">
          <span className="mockups-switcher-label">Screen</span>
          {SCREENS.map((s) => (
            <Link
              key={s.id}
              to={`/mockups/${dir}/${s.id}`}
              className={`mockups-pill${scr === s.id ? ' active' : ''}`}
            >
              {s.label}
            </Link>
          ))}
        </div>
      </div>
      <DirectionComponent screen={scr} />
    </div>
  );
}
