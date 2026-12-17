/*!
 * Method share codec — isomorphic (Node CJS + browser/ESM default import).
 *
 * Encodes a money-making method into a self-contained URL fragment so it can
 * be shared with other users of the app with zero server involvement:
 *   http://<app-origin>/share#RS3M1.<base64url-payload>
 *
 * Payload is versioned JSON with short keys to keep URLs compact:
 *   { v:1, n:name, d:description, k:skill, m:members, r:requirements[],
 *     i:inputs[{id,n,q}], o:outputs[{id,n,q}], x:base_xp, h:iterations_per_hour, u:wiki_url }
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.MethodCodec = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const METHOD_CODEC_VERSION = 1;
  const SHARE_PREFIX = 'RS3M1';
  const MAX_ITEMS = 50;
  const MAX_QUANTITY = 1000000;

  // UTF-8-safe base64url (works in Node >= 16, Electron, and browsers)
  function toBase64Url(str) {
    const bytes = new TextEncoder().encode(str);
    let binary = '';
    for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function fromBase64Url(b64) {
    const normalized = b64.replace(/-/g, '+').replace(/_/g, '/');
    const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  }

  function sanitizeItemList(list, fieldLabel) {
    if (!Array.isArray(list)) {
      throw new Error(`${fieldLabel} must be an array`);
    }
    if (list.length > MAX_ITEMS) {
      throw new Error(`${fieldLabel} cannot exceed ${MAX_ITEMS} items`);
    }
    return list.map((entry) => {
      if (!entry || typeof entry !== 'object') {
        throw new Error(`${fieldLabel} contains an invalid entry`);
      }
      const id = Number(entry.id ?? entry.api_item_id);
      const q = Number(entry.q ?? entry.quantity ?? 1);
      if (!Number.isInteger(id) || id <= 0) {
        throw new Error(`${fieldLabel} entry has an invalid item id`);
      }
      if (!Number.isInteger(q) || q < 1 || q > MAX_QUANTITY) {
        throw new Error(`${fieldLabel} entry "${entry.n || entry.name || id}" has an invalid quantity`);
      }
      const name = String(entry.n ?? entry.name ?? '').trim();
      if (!name || name.length > 200) {
        throw new Error(`${fieldLabel} entry has an invalid item name`);
      }
      return { id, n: name, q };
    });
  }

  function sanitizeRequirements(list) {
    if (!Array.isArray(list)) return [];
    if (list.length > MAX_ITEMS) {
      throw new Error('requirements cannot exceed 50 entries');
    }
    return list.map((entry) => {
      if (!entry || typeof entry !== 'object') {
        throw new Error('requirements contains an invalid entry');
      }
      const type = String(entry.type ?? 'skill').trim();
      if (!['skill', 'quest', 'item', 'other', 'level', 'currency'].includes(type)) {
        throw new Error(`requirements entry has unknown type "${type}"`);
      }
      const label = String(entry.label ?? entry.name ?? '').trim();
      if (!label || label.length > 300) {
        throw new Error('requirements entry has an invalid label');
      }
      return { type, label };
    });
  }

  /**
   * Encode a method object into a share code (without URL).
   * Accepts friendly field names (name, inputs, outputs, ...) OR compact ones.
   */
  function encodeMethod(method) {
    if (!method || typeof method !== 'object') {
      throw new Error('Method payload is required');
    }
    const name = String(method.name ?? method.n ?? '').trim();
    if (!name || name.length > 200) {
      throw new Error('Method name is required (max 200 chars)');
    }
    const description = String(method.description ?? method.d ?? '').slice(0, 5000);

    const payload = {
      v: METHOD_CODEC_VERSION,
      n: name,
      d: description,
      k: String(method.skill ?? method.k ?? '').slice(0, 100),
      m: (method.members ?? method.m ?? true) ? 1 : 0,
      t: String(method.intensity ?? method.t ?? '').slice(0, 50),
      r: sanitizeRequirements(method.requirements ?? method.r),
      i: sanitizeItemList(method.inputs ?? method.i, 'inputs'),
      o: sanitizeItemList(method.outputs ?? method.o, 'outputs'),
      x: Math.round(Number(method.base_xp ?? method.x ?? 0) * 100) / 100 || 0,
      h: Math.max(0, Math.min(1000000, Math.round(Number(method.iterations_per_hour ?? method.h ?? 0)) || 0)),
      u: String(method.wiki_url ?? method.u ?? '').slice(0, 500)
    };

    return SHARE_PREFIX + '.' + toBase64Url(JSON.stringify(payload));
  }

  /**
   * Build a full share URL for an origin (e.g. window.location.origin or the
   * app's own base). Returns origin + '/share#' + code.
   */
  function buildShareUrl(method, origin) {
    const base = String(origin || 'http://127.0.0.1:3003').replace(/\/+$/, '');
    return base + '/share#' + encodeMethod(method);
  }

  /**
   * Decode a share code OR a full share URL (hash extracted automatically).
   * Throws Error with a user-friendly message on any problem.
   */
  function decodeMethod(input) {
    let code = String(input || '').trim();
    if (!code) throw new Error('Share code is empty');
    const hashIndex = code.indexOf('#');
    if (hashIndex !== -1) code = code.slice(hashIndex + 1).trim();

    const dot = code.indexOf('.');
    if (dot === -1 || code.slice(0, dot) !== SHARE_PREFIX) {
      throw new Error('Not a valid method share code');
    }

    let payload;
    try {
      payload = JSON.parse(fromBase64Url(code.slice(dot + 1)));
    } catch {
      throw new Error('Share code is corrupted');
    }
    if (payload.v !== METHOD_CODEC_VERSION) {
      throw new Error(`Unsupported share code version ${payload.v}`);
    }

    const name = String(payload.n ?? '').trim();
    if (!name || name.length > 200) {
      throw new Error('Share code has an invalid method name');
    }

    return {
      version: METHOD_CODEC_VERSION,
      name,
      description: String(payload.d ?? ''),
      skill: String(payload.k ?? ''),
      members: payload.m === 1,
      intensity: String(payload.t ?? ''),
      requirements: sanitizeRequirements(payload.r),
      inputs: sanitizeItemList(payload.i, 'inputs'),
      outputs: sanitizeItemList(payload.o, 'outputs'),
      base_xp: Number(payload.x) || 0,
      iterations_per_hour: Number(payload.h) || 0,
      wiki_url: String(payload.u ?? '')
    };
  }

  return {
    METHOD_CODEC_VERSION,
    SHARE_PREFIX,
    encodeMethod,
    decodeMethod,
    buildShareUrl
  };
});
