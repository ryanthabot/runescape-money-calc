import { useState } from 'react';
import { copyText } from '../clipboard';
import { Field, TextInput } from './FormControls';
import Modal from './Modal';
import { CopyIcon, LinkIcon } from './icons';

const COPY_FAILED = 'Could not access the clipboard — select the link and copy it manually.';
const DEFAULT_HINT =
  'The whole method travels in this link. Anyone who opens it in the app can preview and save the method.';

// A share link as a field with a Copy action: the link sits in a read-only
// field that selects itself when focused (so Ctrl+C works too), and Copy puts
// it on the clipboard. The outcome is said in the field's own lines: "Copied!"
// as a status in the hint's place, and a clipboard that could not be reached
// as the field's error, never a copy that silently did not happen.
export function ShareLinkField({ url, hint }) {
  const [copy, setCopy] = useState('idle');

  const handleCopy = async () => {
    const ok = await copyText(url);
    setCopy(ok ? 'copied' : 'failed');
  };

  return (
    <Field
      label="Share link"
      error={copy === 'failed' ? COPY_FAILED : null}
      hint={copy === 'copied' ? <span role="status">Copied!</span> : hint ?? DEFAULT_HINT}
      action={
        <button type="button" className="ds-btn ds-btn--primary" onClick={handleCopy}>
          <CopyIcon size={16} />
          Copy
        </button>
      }
    >
      <TextInput
        readOnly
        value={url}
        onFocus={(event) => event.target.select()}
        spellCheck={false}
      />
    </Field>
  );
}

// The share link in a dialog named for what it shares.
export function ShareLinkDialog({ name, url, hint, onClose }) {
  return (
    <Modal
      title={`Share "${name}"`}
      icon={<LinkIcon size={20} />}
      onClose={onClose}
      footer={
        <button type="button" className="ds-btn" onClick={onClose}>
          Close
        </button>
      }
    >
      <ShareLinkField url={url} hint={hint} />
    </Modal>
  );
}
