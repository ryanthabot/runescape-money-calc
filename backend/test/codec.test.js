const {
  encodeMethod,
  decodeMethod,
  buildShareUrl,
  SHARE_PREFIX
} = require('../../shared/methodCodec');

const validMethod = () => ({
  name: 'Cut yew longbows',
  description: 'Fletch yew logs into longbow (u). Requires 70 Fletching.',
  skill: 'Fletching',
  members: true,
  requirements: [
    { type: 'skill', label: 'Fletching 70' }
  ],
  inputs: [
    { id: 1517, n: 'Yew logs', q: 1 }
  ],
  outputs: [
    { id: 66, n: 'Longbow (u)', q: 1 }
  ],
  base_xp: 75,
  iterations_per_hour: 2400,
  wiki_url: 'https://runescape.wiki/w/Fletching'
});

describe('methodCodec', () => {
  test('round-trips a full method', () => {
    const code = encodeMethod(validMethod());
    expect(code.startsWith(SHARE_PREFIX + '.')).toBe(true);
    const decoded = decodeMethod(code);
    expect(decoded.name).toBe('Cut yew longbows');
    expect(decoded.skill).toBe('Fletching');
    expect(decoded.members).toBe(true);
    expect(decoded.requirements).toEqual([{ type: 'skill', label: 'Fletching 70' }]);
    expect(decoded.inputs).toEqual([{ id: 1517, n: 'Yew logs', q: 1 }]);
    expect(decoded.outputs).toEqual([{ id: 66, n: 'Longbow (u)', q: 1 }]);
    expect(decoded.base_xp).toBe(75);
    expect(decoded.iterations_per_hour).toBe(2400);
    expect(decoded.wiki_url).toContain('runescape.wiki');
  });

  test('round-trips unicode (item names with special characters)', () => {
    const method = validMethod();
    method.name = 'Potions — flask of builder\u2019s tea ☕';
    method.inputs = [{ id: 1, n: 'Vial of water 💧', q: 1 }];
    const decoded = decodeMethod(encodeMethod(method));
    expect(decoded.name).toBe(method.name);
    expect(decoded.inputs[0].n).toBe('Vial of water 💧');
  });

  test('accepts compact payload keys', () => {
    const code = encodeMethod({ n: 'X', i: [{ id: 5, n: 'Y', q: 2 }], o: [] });
    const decoded = decodeMethod(code);
    expect(decoded.name).toBe('X');
    expect(decoded.inputs[0].q).toBe(2);
  });

  test('decodeMethod extracts the code from a full share URL', () => {
    const url = buildShareUrl(validMethod(), 'http://127.0.0.1:3003/');
    expect(url.startsWith('http://127.0.0.1:3003/share#RS3M1.')).toBe(true);
    const decoded = decodeMethod(url);
    expect(decoded.name).toBe('Cut yew longbows');
  });

  test('rejects empty / garbage input', () => {
    expect(() => decodeMethod('')).toThrow();
    expect(() => decodeMethod('random-garbage')).toThrow();
    expect(() => decodeMethod('RS3M1.not-base64!!')).toThrow();
  });

  test('rejects invalid payloads', () => {
    expect(() => encodeMethod(null)).toThrow();
    expect(() => encodeMethod({ name: '' })).toThrow();
    expect(() => encodeMethod({ name: 'ok', inputs: 'not-an-array' })).toThrow();
    expect(() => encodeMethod({ name: 'ok', inputs: [{ id: 1, n: 'x', q: 0 }] })).toThrow();
    expect(() => encodeMethod({ name: 'ok', inputs: [{ id: 1, n: 'x', q: -5 }] })).toThrow();
    expect(() => encodeMethod({ name: 'ok', inputs: [{ id: 'abc', n: 'x', q: 1 }] })).toThrow();
    expect(() => encodeMethod({ name: 'ok', outputs: [{ id: 1, q: 1 }] })).toThrow(); // missing name
    expect(() => encodeMethod({ name: 'ok', requirements: [{ type: 'weird', label: 'x' }] })).toThrow();
  });

  test('caps over-long lists and quantities instead of encoding them', () => {
    const method = validMethod();
    method.inputs = Array.from({ length: 60 }, (_, i) => ({ id: i + 1, n: 'item' + i, q: 1 }));
    expect(() => encodeMethod(method)).toThrow(/cannot exceed/);
    const big = validMethod();
    big.inputs = [{ id: 1, n: 'x', q: 9999999 }];
    expect(() => encodeMethod(big)).toThrow(/invalid quantity/);
  });

  test('clamps harmless extra fields', () => {
    const method = validMethod();
    method.iterations_per_hour = 99999999;
    method.description = 'x'.repeat(9000);
    const decoded = decodeMethod(encodeMethod(method));
    expect(decoded.iterations_per_hour).toBeLessThanOrEqual(1000000);
    expect(decoded.description.length).toBeLessThanOrEqual(5000);
  });
});
