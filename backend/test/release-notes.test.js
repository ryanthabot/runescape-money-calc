// Pure unit tests for scripts/release-notes.js, the release-notes generator
// (issue #159). They live here only to reuse this Jest setup: no git command
// runs, the commit lists are fixtures shaped like `git log --first-parent`.
const {
  CHORES,
  UNTYPED,
  parsePullRequest,
  groupOfTitle,
  commitsAfter,
  collectPullRequests,
  buildReleaseNotes,
  parseArgs
} = require('../../scripts/release-notes');

// Newest first, the order `git log` prints. The number only pads the sha.
const commit = (n, subject, body = '') => ({
  sha: `0000000000000000000000000000000000000${String(n).padStart(3, '0')}`,
  subject,
  body
});

// A small history with one of everything, oldest at the bottom.
const HISTORY = [
  commit(9, 'Fixed e2e ports so concurrent sessions collide (#162)'),
  commit(8, 'fix(packaging): rebuild the database driver for Electron (#164)'),
  commit(7, 'feat(release): release notes from merged pull requests (#159)'),
  commit(6, 'Merge pull request #46 from ryanthabot/codeden/extract-tokens', 'feat: extract design-system tokens'),
  commit(5, 'ci: add the pull request gate (#48)'),
  commit(4, 'Move a helper without changing behaviour (#150)'),
  commit(3, 'docs: describe the packaging steps (#151)'),
  commit(2, 'test: an end-to-end flow for custom methods (#37)'),
  commit(1, 'chore: drop an unused dependency (#12)'),
  commit(0, 'Set up ESLint for the backend, frontend and shared code')
];

describe('parsePullRequest', () => {
  it('reads the number from a squash commit and strips the suffix from the title', () => {
    expect(parsePullRequest(commit(1, 'Fixed e2e ports (#162)'))).toEqual({
      number: 162,
      title: 'Fixed e2e ports'
    });
  });

  it('keeps a Conventional Commit type in the title', () => {
    expect(parsePullRequest(commit(1, 'fix(frontend)!: a breaking fix (#7)'))).toEqual({
      number: 7,
      title: 'fix(frontend)!: a breaking fix'
    });
    expect(parsePullRequest(commit(1, 'part 1 (Goal 4): the design tokens (#46)')).title).toBe(
      'part 1 (Goal 4): the design tokens'
    );
  });

  it('takes the title of a merge commit from the first line of its body', () => {
    expect(
      parsePullRequest(
        commit(1, 'Merge pull request #29 from ryanthabot/codeden/stable-identities', 'feat: give wiki-sourced methods stable identities\n\nAnd a longer description.')
      )
    ).toEqual({ number: 29, title: 'feat: give wiki-sourced methods stable identities' });
  });

  it('falls back to the subject of a merge commit that has no body', () => {
    const subject = 'Merge pull request #33 from ryanthabot/codeden/fix-paths';
    expect(parsePullRequest(commit(1, subject))).toEqual({ number: 33, title: subject });
  });

  it('returns null for a direct push, which merged no pull request', () => {
    expect(parsePullRequest(commit(1, 'Set up ESLint for the backend, frontend and shared code'))).toBeNull();
    expect(parsePullRequest(commit(1, 'Merges two files by hand'))).toBeNull();
    expect(parsePullRequest(commit(1, 'A number in the middle (#12) of a title'))).toBeNull();
  });

  it('returns null when there is no usable subject', () => {
    expect(parsePullRequest(commit(1, undefined))).toBeNull();
    expect(parsePullRequest(commit(1, ''))).toBeNull();
    expect(parsePullRequest({ sha: 'x' })).toBeNull();
  });
});

// A landing pull request's title: the shape the factory writes when it lands
// a finished branch onto master as one squash commit.
const landingTitle = (landed, number = 1144) =>
  `chore(land): merge pull request #${number} onto master — ${landed}`;

describe('groupOfTitle', () => {
  it('lists the five named types under their headings', () => {
    expect(groupOfTitle('feat: a feature')).toBe('Features');
    expect(groupOfTitle('fix: a fix')).toBe('Fixes');
    expect(groupOfTitle('test: a test')).toBe('Tests');
    expect(groupOfTitle('docs: documentation')).toBe('Docs');
    expect(groupOfTitle('chore: a chore')).toBe(CHORES);
  });

  it('reads the type through a scope and a breaking-change mark', () => {
    expect(groupOfTitle('feat(release): notes')).toBe('Features');
    expect(groupOfTitle('fix(frontend)!: breaking')).toBe('Fixes');
    expect(groupOfTitle('docs(vision): protected paths')).toBe('Docs');
  });

  it('lists every other Conventional Commit type with the chores', () => {
    const types = ['ci', 'refactor', 'perf', 'build', 'style'];
    const groups = Object.fromEntries(types.map((type) => [type, groupOfTitle(`${type}: maintenance`)]));
    expect(groups).toEqual(Object.fromEntries(types.map((type) => [type, CHORES])));
  });

  it("lists the factory's bug type with the fixes", () => {
    expect(groupOfTitle('bug(market): a stored 0-price day is averaged in (#921)')).toBe('Fixes');
    expect(groupOfTitle('bug: a defect')).toBe('Fixes');
  });

  it("places the factory's other types deliberately", () => {
    // Maintenance, so with the chores: perf improves speed rather than fixing
    // a wrong answer, lint and tech_debt are code health, merge lands a pull
    // request.
    expect(groupOfTitle('perf(market): chunk the 90-day scan (#959)')).toBe(CHORES);
    expect(groupOfTitle('lint(e2e): the gate never sees the specs (#990)')).toBe(CHORES);
    expect(groupOfTitle('tech_debt(frontend): one chunked-list hook (#998)')).toBe(CHORES);
    expect(groupOfTitle('merge: land the verified fix (#912)')).toBe(CHORES);
  });

  it('does not guess a type for a title that has none', () => {
    expect(groupOfTitle('Fixed e2e ports so sessions collide')).toBe(UNTYPED);
    expect(groupOfTitle('Calculators (Goal 7, first machine): the alchemiser')).toBe(UNTYPED);
    expect(groupOfTitle('Note: an uppercase word is not a type')).toBe(UNTYPED);
    expect(groupOfTitle('pin a broken arrangement')).toBe(UNTYPED);
    expect(groupOfTitle('Revert "Goal 3\'s done-check: an offline link check"')).toBe(UNTYPED);
  });
});

// A landing pull request files itself under the type of the title it landed,
// not under its own chore type: the landed entry is what a release reader
// wants to find. Everything that is not exactly that shape keeps today's
// behaviour rather than a guess.
describe('a landing pull request ("chore(land): merge pull request #N onto master — <title>")', () => {
  it('is listed under the landed title\'s own heading', () => {
    expect(groupOfTitle(landingTitle('fix(high-alch): an unknown rune price makes the rune cost unknown'))).toBe('Fixes');
    expect(groupOfTitle(landingTitle('feat: the offer hint\'s margin and margin after tax'))).toBe('Features');
    expect(groupOfTitle(landingTitle('bug(market): a stored 0-price day is averaged in'))).toBe('Fixes');
    expect(groupOfTitle(landingTitle('test(e2e): the panels spec axe-scans its states clean'))).toBe('Tests');
    expect(groupOfTitle(landingTitle('docs: describe the packaging steps'))).toBe('Docs');
  });

  it('reads the landed title through a scope and a breaking-change mark', () => {
    expect(groupOfTitle(landingTitle('fix(a11y)!: a breaking drawer fix'))).toBe('Fixes');
    expect(groupOfTitle(landingTitle('feat(design): the three layouts'))).toBe('Features');
  });

  it('keeps the chores when the landed title is itself chore', () => {
    expect(groupOfTitle(landingTitle('chore: drop an unused dependency'))).toBe(CHORES);
    expect(groupOfTitle(landingTitle('chore(release): cut the notes'))).toBe(CHORES);
    expect(groupOfTitle(landingTitle('perf(market): chunk the 90-day scan'))).toBe(CHORES);
    expect(groupOfTitle(landingTitle('ci: add the pull request gate'))).toBe(CHORES);
  });

  it('keeps the chores when what follows the em dash is free prose, not a typed title', () => {
    // The landing titles on master today describe the work in words; a type
    // cannot be guessed from them.
    expect(
      groupOfTitle(
        'chore(land): merge pull request #1144 onto master — an unknown rune price makes the rune cost and profit unknown, not free (closes #1130)'
      )
    ).toBe(CHORES);
    expect(
      groupOfTitle('chore(land): merge pull request #1142 onto master — the fix for the red frontend test on the default branch')
    ).toBe(CHORES);
    expect(groupOfTitle(landingTitle(''))).toBe(CHORES);
  });

  it('keeps the chores when the subject names more than one landed pull request', () => {
    expect(
      groupOfTitle('chore(land): merge pull requests #1144 and #1152 onto master — feat: two lands at once')
    ).toBe(CHORES);
    expect(
      groupOfTitle('chore(land): merge pull request #1144 and pull request #1152 onto master — feat: two lands at once')
    ).toBe(CHORES);
  });

  it('keeps the chores for a nested land whose landed title is another landing', () => {
    expect(
      groupOfTitle('chore(land): merge pull request #1144 onto master — merge pull request #990 onto master — feat: a nested land')
    ).toBe(CHORES);
  });

  it('keeps the chores for the other landing wordings the factory has used', () => {
    expect(groupOfTitle('chore(land): re-enter the design slice 9 landing (pull request #668): the Collections pages in the direction')).toBe(CHORES);
    expect(groupOfTitle('chore(land): land the Trades page from its pull request #887 (closes #236)')).toBe(CHORES);
    expect(groupOfTitle('chore(land): re-enter #326 with its finished implementation: Skill XP calculators (branch of PR #359)')).toBe(CHORES);
  });

  it('files a typed non-landing title that only mentions a pull request as before', () => {
    expect(groupOfTitle('chore: land the design tokens (#46) later')).toBe(CHORES);
    expect(groupOfTitle('merge: land the verified fix (#912)')).toBe(CHORES);
  });
});

describe('commitsAfter', () => {
  it('returns the whole list without a since commit', () => {
    expect(commitsAfter(HISTORY, null)).toBe(HISTORY);
    expect(commitsAfter(HISTORY, undefined)).toBe(HISTORY);
  });

  it('keeps only what is newer than the since commit, which is left out itself', () => {
    const newer = commitsAfter(HISTORY, HISTORY[5].sha);
    expect(newer).toEqual(HISTORY.slice(0, 5));
    expect(newer.some((c) => c.sha === HISTORY[5].sha)).toBe(false);
  });

  it('is empty when the since commit is the newest', () => {
    expect(commitsAfter(HISTORY, HISTORY[0].sha)).toEqual([]);
  });

  it('refuses a since commit that is not on the list', () => {
    expect(() => commitsAfter(HISTORY, 'not-a-sha-in-the-list')).toThrow(/not on the first-parent history/);
  });
});

describe('buildReleaseNotes', () => {
  it('prints one bullet per pull request under its group, in group order, newest first', () => {
    expect(buildReleaseNotes(HISTORY)).toBe(
      [
        '## Features',
        '',
        '- feat(release): release notes from merged pull requests (#159)',
        '- feat: extract design-system tokens (#46)',
        '',
        '## Fixes',
        '',
        '- fix(packaging): rebuild the database driver for Electron (#164)',
        '',
        '## Tests',
        '',
        '- test: an end-to-end flow for custom methods (#37)',
        '',
        '## Docs',
        '',
        '- docs: describe the packaging steps (#151)',
        '',
        '## Chores',
        '',
        '- ci: add the pull request gate (#48)',
        '- chore: drop an unused dependency (#12)',
        '',
        '## Other',
        '',
        '- Fixed e2e ports so concurrent sessions collide (#162)',
        '- Move a helper without changing behaviour (#150)',
        ''
      ].join('\n')
    );
  });

  it("lists a bug(...) title under Fixes and keeps an untyped title under Other", () => {
    const notes = buildReleaseNotes([
      commit(3, 'bug(market-indexes): a series fetched with no previous point (#1025)'),
      commit(2, 'fix(share): derive prices loading from the request (#983)'),
      commit(1, 'Move a helper without changing behaviour (#150)')
    ]);
    expect(notes).toBe(
      [
        '## Fixes',
        '',
        '- bug(market-indexes): a series fetched with no previous point (#1025)',
        '- fix(share): derive prices loading from the request (#983)',
        '',
        '## Other',
        '',
        '- Move a helper without changing behaviour (#150)',
        ''
      ].join('\n')
    );
  });

  it('leaves out a group with no pull request', () => {
    const notes = buildReleaseNotes([commit(2, 'fix: only fix (#5)'), commit(1, 'feat: only feature (#4)')]);
    expect(notes).toBe('## Features\n\n- feat: only feature (#4)\n\n## Fixes\n\n- fix: only fix (#5)\n');
    for (const heading of ['Tests', 'Docs', 'Chores', 'Other']) {
      expect(notes).not.toContain(heading);
    }
  });

  it('lists only the pull requests merged after the since commit', () => {
    const sinceSha = HISTORY[6].sha; // 'docs: describe the packaging steps (#151)'
    const notes = buildReleaseNotes(HISTORY, { sinceSha });
    expect(notes).toBe(
      [
        '## Features',
        '',
        '- feat(release): release notes from merged pull requests (#159)',
        '- feat: extract design-system tokens (#46)',
        '',
        '## Fixes',
        '',
        '- fix(packaging): rebuild the database driver for Electron (#164)',
        '',
        '## Chores',
        '',
        '- ci: add the pull request gate (#48)',
        '',
        '## Other',
        '',
        '- Fixed e2e ports so concurrent sessions collide (#162)',
        '- Move a helper without changing behaviour (#150)',
        ''
      ].join('\n')
    );
    // #151 is the since commit itself; #37 is older than it.
    expect(notes).not.toContain('(#151)');
    expect(notes).not.toContain('(#37)');
  });

  it('covers every merged pull request for a first release, and nothing else', () => {
    const pullRequests = collectPullRequests(HISTORY);
    expect(pullRequests.map((pr) => pr.number)).toEqual([162, 164, 159, 46, 48, 150, 151, 37, 12]);
    // The direct push at the bottom of the history merged no pull request.
    expect(pullRequests.some((pr) => pr.title.startsWith('Set up ESLint'))).toBe(false);
    expect(buildReleaseNotes(HISTORY).match(/^- /gm)).toHaveLength(9);
  });

  it('reports each pull request with the group it is listed under', () => {
    expect(collectPullRequests([HISTORY[2], HISTORY[8]])).toEqual([
      { number: 159, title: 'feat(release): release notes from merged pull requests', group: 'Features' },
      { number: 12, title: 'chore: drop an unused dependency', group: 'Chores' }
    ]);
  });

  it('lists a landing under the landed title\'s heading, as the landing\'s own bullet', () => {
    const notes = buildReleaseNotes([
      commit(
        3,
        'chore(land): merge pull request #864 onto master — fix(seasonal): a row\'s window comes from its leading dated cells (#1158)'
      ),
      commit(
        2,
        'chore(land): merge pull request #1142 onto master — the fix for the red frontend test on the default branch (#1151)'
      ),
      commit(1, 'feat: the offer hint\'s margin (#444)')
    ]);
    // The typed land joins Fixes; the prose land stays with the chores. Both
    // bullets stay the landing pull request's own title and number.
    expect(notes).toBe(
      [
        '## Features',
        '',
        '- feat: the offer hint\'s margin (#444)',
        '',
        '## Fixes',
        '',
        "- chore(land): merge pull request #864 onto master — fix(seasonal): a row's window comes from its leading dated cells (#1158)",
        '',
        '## Chores',
        '',
        '- chore(land): merge pull request #1142 onto master — the fix for the red frontend test on the default branch (#1151)',
        ''
      ].join('\n')
    );
  });

  it('is empty when no pull request was merged', () => {
    expect(buildReleaseNotes([])).toBe('');
    expect(buildReleaseNotes([commit(1, 'A direct push')])).toBe('');
    expect(buildReleaseNotes(HISTORY, { sinceSha: HISTORY[0].sha })).toBe('');
  });
});

describe('parseArgs', () => {
  it('defaults to every merged pull request', () => {
    expect(parseArgs([])).toEqual({ since: null, help: false });
  });

  it('reads the since reference with a space or an equals sign', () => {
    expect(parseArgs(['--since', 'v1.2.3'])).toEqual({ since: 'v1.2.3', help: false });
    expect(parseArgs(['--since=v1.2.3'])).toEqual({ since: 'v1.2.3', help: false });
    expect(parseArgs(['--since', 'baseline-pre-rebuild'])).toEqual({ since: 'baseline-pre-rebuild', help: false });
  });

  it('answers --help and -h', () => {
    expect(parseArgs(['--help'])).toEqual({ since: null, help: true });
    expect(parseArgs(['-h'])).toEqual({ since: null, help: true });
  });

  it('refuses anything else', () => {
    expect(() => parseArgs(['--since'])).toThrow(/needs a tag or commit reference/);
    expect(() => parseArgs(['--since', '--help'])).toThrow(/needs a tag or commit reference/);
    expect(() => parseArgs(['--since='])).toThrow(/needs a tag or commit reference/);
    expect(() => parseArgs(['v1.2.3'])).toThrow(/unknown argument "v1.2.3"/);
    expect(() => parseArgs(['--verbose'])).toThrow(/unknown argument "--verbose"/);
  });
});
