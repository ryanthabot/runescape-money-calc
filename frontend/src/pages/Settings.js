import { useLayout } from '../context/LayoutContext';
import '../styles/Settings.css';

function Settings() {
  const { layout, setLayout, layouts } = useLayout();

  return (
    <div className="settings-page">
      <header className="page-header">
        <h1 className="page-title">Settings</h1>
      </header>

      <section className="settings-section" aria-labelledby="layout-heading">
        <div className="settings-section-header">
          <h2 id="layout-heading" className="settings-section-title">Layout</h2>
          <p className="settings-section-intro">
            How pages arrange their content. The choice is saved on this machine and applies everywhere.
          </p>
        </div>

        <div className="settings-layout-options" role="radiogroup" aria-labelledby="layout-heading">
          {layouts.map((option) => (
            <label
              key={option.id}
              className={`layout-option${layout === option.id ? ' layout-option--current' : ''}`}
            >
              <input
                type="radio"
                name="layout"
                value={option.id}
                checked={layout === option.id}
                onChange={() => setLayout(option.id)}
              />
              <span className="layout-option-body">
                <span className="layout-option-head">
                  <span className="layout-option-name">{option.label}</span>
                  {option.id === 'cards' && (
                    <span className="rs-badge rs-badge--gold">Default</span>
                  )}
                </span>
                <span className="layout-option-description">{option.description}</span>
              </span>
            </label>
          ))}
        </div>
      </section>
    </div>
  );
}

export default Settings;
