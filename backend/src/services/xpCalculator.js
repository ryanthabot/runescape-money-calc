// Skill XP calculator: what reaching a level range costs and how long it
// takes, from the methods' own economics. Pure - the route supplies the
// decorated methods, the shared XP curve (shared/xpCurve.js) and the price
// snapshot's age, and this module only ranks and computes.
//
// Money follows the methods engine: profit is computed live from the daily
// guide prices of a method's inputs and outputs (services/methodView.js), so
// it carries no Grand Exchange tax and no wastage. A method with unknown
// prices or no positive XP rate is excluded with its reason, never folded in
// as 0 (the #256 convention).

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

function priceFields(priceMeta) {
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

function rankedEntry(method, xpNeeded, priceMeta) {
  const costPerXp = zeroNormalized(-method.profitPerHour / method.xpPerHour);
  const hoursToTarget = xpNeeded / method.xpPerHour;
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
    ...priceFields(priceMeta),
    cost_per_xp: costPerXp,
    hours_to_target: zeroNormalized(hoursToTarget),
    estimated_total_cost: zeroNormalized(costPerXp * xpNeeded),
    wiki_stated: wikiStated(method)
  };
}

// One plan for a skill and a level range. `curve` is shared/xpCurve.js:
// { xpForLevel(level), MAX_LEVEL }.
function buildXpPlan({ skill, from, to, methods, curve, priceMeta, now }) {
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
      ranked.push(rankedEntry(method, xpNeeded, priceMeta));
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
    ...priceFields(priceMeta),
    as_of: now == null ? null : new Date(now).toISOString(),
    methods: ranked,
    excluded,
    not_covered: NOT_COVERED
  };
}

module.exports = { buildXpPlan, NOT_COVERED };
