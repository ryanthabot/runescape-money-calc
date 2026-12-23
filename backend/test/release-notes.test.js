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
  commit(11, 'bug(market-home): a failed next chunk wipes a price table\'s rows and its Retry restarts from the top (#949)'),
  commit(10, 'perf(market): chunk the stats cache\'s 90-day scan so a poll does not block the event loop (#959)'),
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

describe('groupOfTitle', () => {
  it('lists the six named types under their headings', () => {
    expect(groupOfTitle('feat: a feature')).toBe('Features');
    expect(groupOfTitle('fix: a fix')).toBe('Fixes');
    expect(groupOfTitle('perf: a speedup')).toBe('Performance');
    expect(groupOfTitle('test: a test')).toBe('Tests');
    expect(groupOfTitle('docs: documentation')).toBe('Docs');
    expect(groupOfTitle('chore: a chore')).toBe(CHORES);
  });

  it('reads the type through a scope and a breaking-change mark', () => {
    expect(groupOfTitle('feat(release): notes')).toBe('Features');
    expect(groupOfTitle('fix(frontend)!: breaking')).toBe('Fixes');
    expect(groupOfTitle('perf(market): chunked')).toBe('Performance');
    expect(groupOfTitle('docs(vision): protected paths')).toBe('Docs');
  });

  it('reads the factory\'s own word for a type as its standard heading (issue #1018)', () => {
    expect(groupOfTitle('bug(market-indexes): a backed-off series\' day change carries no age of its own')).toBe('Fixes');
    expect(groupOfTitle('bug: a fix without a scope')).toBe('Fixes');
    expect(groupOfTitle('feature(search): item nicknames')).toBe('Features');
  });

  it('reads a multi-word type written with an underscore', () => {
    expect(groupOfTitle('tech_debt(figures): share the stored-day wording')).toBe(CHORES);
    expect(groupOfTitle('tech_debt: a refactor')).toBe(CHORES);
  });

  it('lists every other Conventional Commit type with the chores', () => {
    const types = ['ci', 'refactor', 'lint', 'merge', 'land', 'build', 'style'];
    const groups = Object.fromEntries(types.map((type) => [type, groupOfTitle(`${type}: maintenance`)]));
    expect(groups).toEqual(Object.fromEntries(types.map((type) => [type, CHORES])));
  });

  it('does not guess a type for a title that has none', () => {
    expect(groupOfTitle('Fixed e2e ports so sessions collide')).toBe(UNTYPED);
    expect(groupOfTitle('Calculators (Goal 7, first machine): the alchemiser')).toBe(UNTYPED);
    expect(groupOfTitle('Note: an uppercase word is not a type')).toBe(UNTYPED);
    expect(groupOfTitle('pin a broken arrangement')).toBe(UNTYPED);
    expect(groupOfTitle('Revert "Goal 3\'s done-check: an offline link check"')).toBe(UNTYPED);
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
        '- bug(market-home): a failed next chunk wipes a price table\'s rows and its Retry restarts from the top (#949)',
        '- fix(packaging): rebuild the database driver for Electron (#164)',
        '',
        '## Performance',
        '',
        '- perf(market): chunk the stats cache\'s 90-day scan so a poll does not block the event loop (#959)',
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

  it('leaves out a group with no pull request', () => {
    const notes = buildReleaseNotes([commit(2, 'fix: only fix (#5)'), commit(1, 'feat: only feature (#4)')]);
    expect(notes).toBe('## Features\n\n- feat: only feature (#4)\n\n## Fixes\n\n- fix: only fix (#5)\n');
    for (const heading of ['Tests', 'Docs', 'Chores', 'Other']) {
      expect(notes).not.toContain(heading);
    }
  });

  it('lists only the pull requests merged after the since commit', () => {
    const sinceSha = HISTORY[8].sha; // 'docs: describe the packaging steps (#151)'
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
        '- bug(market-home): a failed next chunk wipes a price table\'s rows and its Retry restarts from the top (#949)',
        '- fix(packaging): rebuild the database driver for Electron (#164)',
        '',
        '## Performance',
        '',
        '- perf(market): chunk the stats cache\'s 90-day scan so a poll does not block the event loop (#959)',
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
    expect(pullRequests.map((pr) => pr.number)).toEqual([949, 959, 162, 164, 159, 46, 48, 150, 151, 37, 12]);
    // The direct push at the bottom of the history merged no pull request.
    expect(pullRequests.some((pr) => pr.title.startsWith('Set up ESLint'))).toBe(false);
    expect(buildReleaseNotes(HISTORY).match(/^- /gm)).toHaveLength(11);
  });

  it('reports each pull request with the group it is listed under', () => {
    const commits = [
      commit(3, 'bug(market-indexes): a backed-off series\' day change carries no age of its own (#942)'),
      commit(2, 'feat(release): release notes from merged pull requests (#159)'),
      commit(1, 'chore: drop an unused dependency (#12)')
    ];
    expect(collectPullRequests(commits)).toEqual([
      {
        number: 942,
        title: 'bug(market-indexes): a backed-off series\' day change carries no age of its own',
        group: 'Fixes'
      },
      { number: 159, title: 'feat(release): release notes from merged pull requests', group: 'Features' },
      { number: 12, title: 'chore: drop an unused dependency', group: 'Chores' }
    ]);
  });

  it('is empty when no pull request was merged', () => {
    expect(buildReleaseNotes([])).toBe('');
    expect(buildReleaseNotes([commit(1, 'A direct push')])).toBe('');
    expect(buildReleaseNotes(HISTORY, { sinceSha: HISTORY[0].sha })).toBe('');
  });

  it('lists a bug(...) title under Fixes, not Chores (issue #1018)', () => {
    const notes = buildReleaseNotes([
      commit(1, 'bug(market-home): a failed next chunk wipes a price table\'s rows and its Retry restarts from the top (#949)')
    ]);
    expect(notes).toBe(
      '## Fixes\n\n- bug(market-home): a failed next chunk wipes a price table\'s rows and its Retry restarts from the top (#949)\n'
    );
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
