import { useState } from 'react';
import { Link } from 'react-router-dom';
import { createMethod, getApiErrorMessage } from '../api';
// The shared codec is a UMD module (CJS + browser global). Vite only converts
// CJS inside node_modules, so this import is for the side effect of evaluating
// it — in the browser it registers itself on `self` as MethodCodec.
import '../../../shared/methodCodec.js';
import MethodForm, { CATEGORY_OPTIONS, INTENSITY_OPTIONS } from '../components/MethodForm';
import PageHeader from '../components/PageHeader';
import Section from '../components/Section';
import { ShareLinkDialog } from '../components/MethodShare';
import { Field, TextArea } from '../components/FormControls';
import { LinkIcon } from '../components/icons';
import { isWikiPageUrl } from '../isWikiPage';
import { checkDecodedMethod, checkShareCodeLength } from '../shareCodeLimits';
import '../styles/ShareImport.css';

const MethodCodec = typeof self !== 'undefined' ? self.MethodCodec : undefined;

const NOT_WIKI = 'The wiki address in this link is not a runescape.wiki page, so it was not imported';

// Decoded share methods use compact item keys ({id, n, q}); map them back to
// the friendly field names the create endpoint expects.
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

// The decoded method in the form's own shape, for the read-only form. A share
// link carries quantities only: there is no price to show until it is saved.
function decodedToForm(decoded) {
  const items = (list) => (list || []).map((i) => ({ id: i.id, name: i.n, quantity: i.q, price: null }));
  return {
    name: decoded.name || '',
    skill: decoded.skill || '',
    category: CATEGORY_OPTIONS.includes(decoded.category) ? decoded.category : 'other',
    members: !!decoded.members,
    intensity: INTENSITY_OPTIONS.includes(decoded.intensity) ? decoded.intensity : '',
    description: decoded.description || '',
    base_xp: decoded.base_xp ?? '',
    iterations_per_hour: decoded.iterations_per_hour ?? '',
    wiki_url: decoded.wiki_url || '',
    inputs: items(decoded.inputs),
    outputs: items(decoded.outputs),
    requirements: (decoded.requirements || []).map((r) => ({ type: r.type, label: r.label }))
  };
}

// A share link lands on /share#RS3M1... — decode the fragment, once, before
// the first render: the share route always arrives fresh via a link.
function readFragment(hash) {
  if (!hash || hash.length <= 1 || !MethodCodec) return { method: null, error: null };
  try {
    checkShareCodeLength(hash);
    return { method: checkDecodedMethod(MethodCodec.decodeMethod(hash)), error: null };
  } catch (err) {
    console.error('Decode error:', err);
    return { method: null, error: err.message || 'This share link is invalid or corrupted.' };
  }
}

function ShareImport() {
  // share: { method (the decoded payload, null until one is read), error }.
  const [share, setShare] = useState(() => readFragment(window.location.hash));
  const [saved, setSaved] = useState(false);
  const [saveState, setSaveState] = useState(null); // { type, text }
  const [saving, setSaving] = useState(false);
  const [pasteText, setPasteText] = useState('');
  const [sharing, setSharing] = useState(null);

  const method = share.method;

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
  const handleShareOnward = () => {
    try {
      setSharing({ name: method.name, url: MethodCodec.buildShareUrl(method, window.location.origin) });
    } catch (err) {
      console.error('Share encode error:', err);
      setSaveState({ type: 'error', text: err.message || 'Failed to rebuild the share link' });
    }
  };

  const handlePasteImport = () => {
    const raw = pasteText.trim();
    if (!raw) return;
    const next = readFragment(raw);
    setPasteText('');
    setShare(next);
    if (next.method) {
      setSaved(false);
      setSaveState(null);
    }
  };

  const wikiProblem = Boolean(method?.wiki_url) && !isWikiPageUrl(method.wiki_url);

  return (
    <div className="share-import-page">
      <PageHeader
        title="Import Shared Method"
        subtitle="Check a method someone shared with you, then save it to My Methods."
        actions={
          method ? (
            <>
              <button type="button" className="ds-btn" onClick={handleShareOnward}>
                <LinkIcon size={16} />
                Share onward
              </button>
              {saved ? (
                <Link to="/my-methods" className="ds-btn ds-btn--primary">
                  View in My Methods
                </Link>
              ) : (
                <button
                  type="button"
                  className="ds-btn ds-btn--primary"
                  onClick={handleSave}
                  disabled={saving}
                >
                  {saving && <span className="ds-btn-spinner" aria-hidden="true" />}
                  {saving ? 'Saving…' : 'Save to My Methods'}
                </button>
              )}
            </>
          ) : null
        }
      />

      {method ? (
        <Section title="Shared method">
          <MethodForm
            form={decodedToForm(method)}
            readOnly
            errors={wikiProblem ? { wiki_url: NOT_WIKI } : {}}
          >
            <p className="share-import-note">
              Quantities only — prices are recalculated from the live market when you save.
            </p>
          </MethodForm>
          {saveState && (
            <div
              className={saveState.type === 'success' ? 'success-message' : 'error-message'}
              role={saveState.type === 'success' ? 'status' : 'alert'}
              aria-live={saveState.type === 'success' ? 'polite' : 'assertive'}
            >
              {saveState.text}
            </div>
          )}
        </Section>
      ) : (
        <Section title="Import a shared method">
          {share.error && (
            <div className="error-message" role="alert">
              {share.error} — you can paste the share code manually below.
            </div>
          )}
          <Field
            label="Share link or code"
            hint={
              <>
                Money-making methods can be shared as links or codes that look like RS3M1.xxxx... —
                the whole method travels inside the link, no server involved. Paste one below to
                preview and save it.
              </>
            }
            action={
              <button
                type="button"
                className="ds-btn"
                onClick={handlePasteImport}
                disabled={!pasteText.trim()}
              >
                Import
              </button>
            }
          >
            <TextArea
              rows={2}
              value={pasteText}
              onChange={(event) => setPasteText(event.target.value)}
              placeholder="http://.../share#RS3M1... or RS3M1..."
              spellCheck={false}
            />
          </Field>
        </Section>
      )}

      {sharing && <ShareLinkDialog name={sharing.name} url={sharing.url} onClose={() => setSharing(null)} />}
    </div>
  );
}

export default ShareImport;
