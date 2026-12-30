// Skill XP calculator: what reaching a level range costs and how long it
// takes, from the methods' own economics. Pure - the route supplies the
// decorated methods, the shared XP curve (shared/xpCurve.js), the request's
// price basis (the response's price_basis summary, issue #1514) and the
// clock, and this module only ranks and computes.
//
// Money follows the methods engine: profit is computed live on the request's
// price basis (services/methodView.js — an input at its instant-buy price, an
// output at its instant-sell price, the guide price as the shown fallback),
// so it carries no Grand Exchange tax and no wastage. A method with unknown
// prices or no positive XP rate is excluded with its reason, never folded in
// as 0 (the #256 convention). Each ranked entry carries its own method's
// basis and ages by the stalest price that entered it (the price-age
// doctrine's total rule); the plan ages by the stalest among them.

const { compareCodeUnits } = require('./compareCodeUnits');

const XP_RATE_KIND_BY_SOURCE = { custom: 'user-entered' };

// Anything else is wiki-derived: wiki-harvested rows state their XP entry
// outright, and the built-in seeds are curated from wiki money-making pages.
function xpRateKind(source) {
  return XP_RATE_KIND_BY_SOURCE[source] || 'wiki-stated';
}

const NOT_COVERED = [
  'Level boosts and bonus XP: a boosted or doubled XP hour earns more than the base rate.',
  'Wastage, misclicks and outliers: each method’s rate is the one on that method, not a measured average.',
  'Grand Exchange tax: method profit is the raw input/output price difference, as in Methods.',
  'Level and quest requirements: every method is ranked whether or not a player can do it yet.'
];

// The words a figure's prices are on: the basis's own (a real-time trade
// priced any of them), else the guide price's.
function priceKindWords(basis) {
  return basis && basis.basis === 'realtime' ? 'real-time prices' : 'guide price (daily)';
}

// The age of an instant at now, in whole seconds; null without an instant.
function ageSecondsAt(time, now) {
  if (time == null || now == null) return null;
  const ms = Date.parse(time);
  return Number.isFinite(ms) ? Math.max(0, Math.round((now - ms) / 1000)) : null;
}

// The instant a decorated method's figures age by: the stalest among its
// entries' own price_time (the total rule), or null when it states none.
function methodStalestTime(method) {
  let stalest = null;
  for (const entry of [...(method.inputs || []), ...(method.outputs || [])]) {
    if (!entry || entry.price_time == null) continue;
    const ms = Date.parse(entry.price_time);
    if (!Number.isFinite(ms)) continue;
    if (stalest === null || ms < stalest) stalest = ms;
  }
  return stalest === null ? null : new Date(stalest).toISOString();
}

// The plan's own price fields: with the request's price basis, the kind is
// the basis's words and the age is the stalest instant among the ranked
// entries' own (the plan is one figure over all of them); without one (the
// unit tests' priceMeta), the snapshot's own kind and age.
function priceFields(priceBasis, priceMeta, ranked, now) {
  if (priceBasis) {
    let stalest = null;
    for (const entry of ranked) {
      if (entry.price_fetched_at == null) continue;
      const ms = Date.parse(entry.price_fetched_at);
      if (!Number.isFinite(ms)) continue;
      if (stalest === null || ms < stalest) stalest = ms;
    }
    const fetchedAt = stalest === null ? null : new Date(stalest).toISOString();
    return {
      price_kind: priceKindWords(priceBasis),
      price_basis: priceBasis,
      price_fetched_at: fetchedAt,
      price_age_seconds: ageSecondsAt(fetchedAt, now)
    };
  }
  const meta = priceMeta || {};
  return {
    price_kind: 'guide price (daily)',
    price_fetched_at: meta.fetched_at ?? null,
    price_age_seconds: meta.age_seconds ?? null
  };
}

function zeroNormalized(value) {
  // -0 is not a useful answer for "no XP to gain yet".
  return value === 0 ? 0 : value;
}

// The wiki's own economics for a wiki-derived method, as a cross-check beside
// the live computation: its stated profit and the XP per hour its XP entry and
// action rate imply. Null when the method carries no wiki-stated profit.
function wikiStated(method) {
  if (!String(method.source || '').startsWith('wiki-') || method.stated_profit == null) {
    return null;
  }
  const xpPerHour = method.xpPerHour > 0 ? method.xpPerHour : null;
  return {
    kind: 'wiki-stated',
    profit_per_hour: method.stated_profit,
    xp_per_hour: xpPerHour,
    cost_per_xp: xpPerHour == null ? null : -method.stated_profit / xpPerHour
  };
}

function excludedEntry(method, reason) {
  const messages = {
    prices_unknown: 'An input or output has no price, so its profit would be invented',
    no_xp_rate: 'No positive XP per hour (no action rate or no XP per action)'
  };
  return {
    id: method.id,
    name: method.name,
    skill: method.skill,
    source: method.source,
    wiki_url: method.wiki_url || null,
    reason,
    message: messages[reason]
  };
}

function rankedEntry(method, xpNeeded, priceMeta, now) {
  const costPerXp = zeroNormalized(-method.profitPerHour / method.xpPerHour);
  const hoursToTarget = xpNeeded / method.xpPerHour;
  // The entry ages by the stalest of its own method's prices; a method that
  // states none (no priced entries) takes the snapshot's age the plan was
  // handed, as every entry once did.
  const ownTime = methodStalestTime(method);
  const fetchedAt = ownTime !== null ? ownTime : (priceMeta && priceMeta.fetched_at) || null;
  const ageSeconds =
    ownTime !== null ? ageSecondsAt(ownTime, now) : (priceMeta && priceMeta.age_seconds) || null;
  return {
    id: method.id,
    name: method.name,
    skill: method.skill,
    source: method.source,
    members: method.members,
    wiki_url: method.wiki_url || null,
    base_xp: method.base_xp,
    iterations_per_hour: method.iterations_per_hour,
    xp_per_hour: method.xpPerHour,
    xp_rate_kind: xpRateKind(method.source),
    profit_per_hour: method.profitPerHour,
    profit_kind: 'live-computed',
    // What this method's figures are priced on — its own basis and counts,
    // the methods engine's — and their age.
    ...(method.price_basis ? { price_basis: method.price_basis } : {}),
    price_kind: priceKindWords(method.price_basis),
    price_fetched_at: fetchedAt,
    price_age_seconds: ageSeconds,
    cost_per_xp: costPerXp,
    hours_to_target: zeroNormalized(hoursToTarget),
    estimated_total_cost: zeroNormalized(costPerXp * xpNeeded),
    wiki_stated: wikiStated(method)
  };
}

// One plan for a skill and a level range. `curve` is shared/xpCurve.js:
// { xpForLevel(level), MAX_LEVEL }. `priceBasis` is the request's
// price_basis summary (the route's); `priceMeta` is the older snapshot meta
// a caller without a basis hands in.
function buildXpPlan({ skill, from, to, methods, curve, priceMeta, priceBasis = null, now }) {
  const xpNeeded = Math.max(0, curve.xpForLevel(to) - curve.xpForLevel(from));
  const wanted = String(skill).toLowerCase();

  const ranked = [];
  const excluded = [];
  for (const method of methods || []) {
    if (String(method.skill || '').toLowerCase() !== wanted) continue;
    if (method.prices_known === false) {
      excluded.push(excludedEntry(method, 'prices_unknown'));
    } else if (!(method.xpPerHour > 0)) {
      excluded.push(excludedEntry(method, 'no_xp_rate'));
    } else {
      ranked.push(rankedEntry(method, xpNeeded, priceMeta, now));
    }
  }

  // Cheapest training first: a profitable method's cost per XP is negative,
  // so it pays you to train and leads the list. Name breaks ties, in
  // code-unit order (services/compareCodeUnits.js) so the ranking is the
  // same on every machine.
  ranked.sort((a, b) => a.cost_per_xp - b.cost_per_xp || compareCodeUnits(a.name, b.name));

  return {
    skill,
    from,
    to,
    xp_needed: xpNeeded,
    xp_curve: { kind: 'wiki-stated', source: 'RuneScape XP curve', max_level: curve.MAX_LEVEL },
    ...priceFields(priceBasis, priceMeta, ranked, now),
    as_of: now == null ? null : new Date(now).toISOString(),
    methods: ranked,
    excluded,
    not_covered: NOT_COVERED
  };
}

module.exports = { buildXpPlan, NOT_COVERED };
