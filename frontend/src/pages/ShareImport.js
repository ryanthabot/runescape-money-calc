import { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import { createMethod, getApiErrorMessage } from '../api';
// The shared codec is a UMD module (CJS + browser global). Vite only converts
// CJS inside node_modules, so this import is for the side effect of evaluating
// it — in the browser it registers itself on `self` as MethodCodec.
import '../../../shared/methodCodec.js';
import '../../../shared/wikiUrl.js';

const MethodCodec = typeof self !== 'undefined' ? self.MethodCodec : undefined;
const _WikiUrl = typeof self !== 'undefined' ? self.WikiUrl : undefined;
const isWikiPageUrl = (value) => (_WikiUrl ? _WikiUrl.isWikiPageUrl(value) : false);
import WikiLink from '../components/WikiLink';
import { formatNumber } from '../money';
import '../styles/ShareImport.css';

// Decoded share methods use compact item keys ({id, n, q}); map them to the
// friendly field names the create endpoint expects.
function decodedToPayload(decoded) {
  return {
    name: decoded.name,
    skill: decoded.skill || '',
    category: 'other',
    members: decoded.members,
    intensity: decoded.intensity || '',
    description: decoded.description || '',
    requirements: (decoded.requirements || []).map((r) => ({ type: r.type, label: r.label })),
    inputs: (decoded.inputs || []).map((i) => ({ id: i.id, name: i.n, quantity: i.q })),
    outputs: (decoded.outputs || []).map((o) => ({ id: o.id, name: o.n, quantity: o.q })),
    base_xp: decoded.base_xp || 0,
    iterations_per_hour: decoded.iterations_per_hour || 0,
    wiki_url: isWikiPageUrl(decoded.wiki_url) ? decoded.wiki_url : ''
  };
}

// navigator.clipboard first, legacy execCommand fallback for older/insecure contexts
async function copyToClipboard(text) {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch (err) {
    console.warn('Clipboard API failed, falling back:', err);
  }
  try {
    const el = document.createElement('textarea');
    el.value = text;
    el.style.position = 'fixed';
    el.style.opacity = '0';
    document.body.appendChild(el);
    el.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(el);
    return ok;
  } catch (err) {
    console.error('Copy failed:', err);
    return false;
  }
}

function ShareImport() {
  const [method, setMethod] = useState(null); // decoded share payload
  const [decodeError, setDecodeError] = useState(null);
  const [saveState, setSaveState] = useState(null); // {type, text}
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);
  const [pasteText, setPasteText] = useState('');
  const [copied, setCopied] = useState(false);

  // Share links land on /share#RS3M1... — decode the hash once on mount.
  useEffect(() => {
    const hash = window.location.hash;
    if (hash && hash.length > 1) {
      try {
        setMethod(MethodCodec.decodeMethod(hash));
        setDecodeError(null);
      } catch (err) {
        console.error('Decode error:', err);
        setMethod(null);
        setDecodeError(err.message || 'This share link is invalid or corrupted.');
      }
    }
    // Runs once on mount; the share route always arrives fresh via a link.
  }, []);

  const handleSave = async () => {
    if (!method || saving) return;
    try {
      setSaving(true);
      setSaveState(null);
      await createMethod(decodedToPayload(method));
      setSaved(true);
      setSaveState({ type: 'success', text: `"${method.name}" is now in My Methods.` });
    } catch (err) {
      console.error('Save error:', err);
      setSaveState({ type: 'error', text: getApiErrorMessage(err, 'Failed to save method') });
    } finally {
      setSaving(false);
    }
  };

  // Share onward: the decoded payload re-encodes as-is (compact keys accepted).
  const handleShareOnward = async () => {
    if (!method) return;
    setCopied(false);
    try {
      const url = MethodCodec.buildShareUrl(method, window.location.origin);
      const ok = await copyToClipboard(url);
      setCopied(ok);
      if (!ok) {
        setSaveState({
          type: 'error',
          text: 'Could not access the clipboard — copy the link manually below.'
        });
      }
    } catch (err) {
      console.error('Share encode error:', err);
      setSaveState({ type: 'error', text: err.message || 'Failed to rebuild the share link' });
    }
  };

  const handlePasteImport = () => {
    const raw = pasteText.trim();
    if (!raw) return;
    try {
      const decoded = MethodCodec.decodeMethod(raw);
      setMethod(decoded);
      setDecodeError(null);
      setSaved(false);
      setSaveState(null);
      setPasteText('');
      setCopied(false);
    } catch (err) {
      console.error('Paste decode error:', err);
      setMethod(null);
      setDecodeError(err.message || 'Not a valid method share code.');
    }
  };

  const renderPasteBox = () => (
    <div className="paste-box">
      <h3>Import a shared method</h3>
      <p>
        Money-making methods can be shared as links or codes that look like{' '}
        <code>RS3M1.xxxx...</code> — the whole method travels inside the link, no
        server involved. Paste one below to preview and save it.
      </p>
      <div className="paste-row">
        <textarea
          value={pasteText}
          onChange={(e) => setPasteText(e.target.value)}
          placeholder="http://.../share#RS3M1... or RS3M1..."
          rows={2}
        />
        <button
          className="secondary-btn"
          onClick={handlePasteImport}
          disabled={!pasteText.trim()}
        >
          Import
        </button>
      </div>
    </div>
  );

  const renderItemList = (label, items) => (
    <div className="preview-io">
      <h4>{label} ({items.length})</h4>
      {items.length === 0 ? (
        <p className="preview-empty">None</p>
      ) : (
        <ul>
          {items.map((item) => (
            <li key={item.id}>
              <span className="preview-item-name">{item.n}</span>
              <span className="preview-item-qty">×{formatNumber(item.q)}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );

  return (
    <div className="share-import-page">
      <h2 className="page-title">Import Shared Method</h2>

      {method ? (
        <div className="share-preview">
          <div className="preview-header">
            <h3 className="preview-name">{method.name}</h3>
            {method.skill && <span className="skill-badge">{method.skill}</span>}
            {method.intensity && (
              <span className="intensity-badge">Intensity: {method.intensity}</span>
            )}
            <span className={`access-tag ${method.members ? 'members' : 'f2p'}`}>
              {method.members ? 'Members' : 'F2P'}
            </span>
          </div>

          {method.description && (
            <p className="preview-description">{method.description}</p>
          )}

          {(method.requirements || []).length > 0 && (
            <div className="preview-section">
              <h4>Requirements</h4>
              <div className="requirement-chips">
                {method.requirements.map((req, index) => (
                  <span key={index} className="requirement-chip">
                    <span className="requirement-type">{req.type}</span> {req.label}
                  </span>
                ))}
              </div>
            </div>
          )}

          <div className="preview-columns">
            {renderItemList('Inputs', method.inputs || [])}
            {renderItemList('Outputs', method.outputs || [])}
          </div>

          <p className="preview-note">Quantities only — prices are recalculated from the live market when you save.</p>

          {(method.base_xp > 0 || method.iterations_per_hour > 0) && (
            <div className="preview-stats">
              {method.base_xp > 0 && (
                <span>{formatNumber(method.base_xp)} base xp/iter</span>
              )}
              {method.iterations_per_hour > 0 && (
                <span>{formatNumber(method.iterations_per_hour)} iterations/hr</span>
              )}
            </div>
          )}

          {method.wiki_url && (
            isWikiPageUrl(method.wiki_url)
              ? <WikiLink href={method.wiki_url} className="preview-wiki-link" />
              : <p className="preview-note">The wiki address in this link is not a runescape.wiki page, so it was not imported</p>
          )}

          {saveState && (
            <div className={saveState.type === 'success' ? 'success-message' : 'error-message'} role={saveState.type === 'success' ? 'status' : 'alert'} aria-live={saveState.type === 'success' ? 'polite' : 'assertive'}>
              {saveState.text}
            </div>
          )}

          <div className="share-actions">
            {!saved ? (
              <button className="primary-btn" onClick={handleSave} disabled={saving}>
                {saving ? 'Saving...' : 'Save to My Methods'}
              </button>
            ) : (
              <Link to="/my-methods" className="primary-btn link-btn">
                View in My Methods
              </Link>
            )}
            <button className="secondary-btn" onClick={handleShareOnward}>
              Share onward
            </button>
            {copied && <span className="copied-flag" role="status" aria-live="polite">Copied!</span>}
          </div>
        </div>
      ) : decodeError ? (
        <>
          <div className="error-message" role="alert" aria-live="assertive">
            {decodeError} — you can paste the share code manually below.
          </div>
          {renderPasteBox()}
        </>
      ) : (
        renderPasteBox()
      )}
    </div>
  );
}

export default ShareImport;
