import { useCallback, useEffect, useState } from 'react';
import { getApiErrorMessage, getStorage } from '../api';
import { DEFAULT_LAYOUT, useLayout } from '../context/LayoutContext';
import { useTheme } from '../context/ThemeContext';
import Badge from '../components/Badge';
import ChoiceCard from '../components/ChoiceCard';
import Chip from '../components/Chip';
import {
  DataStatus,
  DataStatusSkeleton,
  describeArchiveCoverage,
  guidePricesUpdatedAt,
  statusUpdatedAt,
  useMarketStatus
} from '../components/DataStatus';
import ErrorState from '../components/ErrorState';
import { Field, Fieldset, TextInput } from '../components/FormControls';
import Note from '../components/Note';
import PageHeader from '../components/PageHeader';
import PendingFigure from '../components/PendingFigure';
import SkeletonStats from '../components/SkeletonStats';
import Section from '../components/Section';
import Stat from '../components/Stat';
import UnknownFigure from '../components/UnknownFigure';
import WikiAttribution from '../components/WikiAttribution';
import { CopyIcon, ExternalLinkIcon, FolderIcon, BarsIcon } from '../components/icons';
import { copyText } from '../clipboard';
import '../styles/Settings.css';

// Settings, in the direction (docs/design/direction.md, section 6.21): the
// shared page header with the app's own status chip; then four regions, each
// a Section in its layout's container — Appearance (the theme as two
// press-chips, the layout as three choice cards with a preview each), Prices
// (a strip of three Stats aging each kind of price the app reads), Your data
// (the folder everything is kept in, with a Copy action, the archive's
// coverage in words and the backup note)
// and Sources (where the app's numbers come from). The page offers no refresh
// and no interval: the backend exposes neither yet (section 6.21), and a
// control that changes nothing would be a lie. An unknown figure is the em
// dash with its reason, never 0.

// The three kinds of price the app reads, in the order a player meets them.
// Each tile ages its own kind by the moment the status route names for it;
// the guide prices fall back to the last snapshot before this run has
// fetched the catalogue, as every page's guide-prices chip does (6.2).
const PRICE_SOURCES = [
  {
    key: 'live',
    label: 'Live prices',
    updatedAt: (status) => status?.last_live_prices,
    hint: 'Instant buy and sell · every 15 minutes'
  },
  {
    key: 'guide',
    label: 'Guide prices',
    updatedAt: guidePricesUpdatedAt,
    hint: 'Daily figures for every item · read again hourly'
  },
  {
    key: 'history',
    label: 'Price history',
    updatedAt: (status) => status?.last_snapshot,
    hint: 'The app’s own hourly snapshot'
  }
];

// Where the app's numbers and pages come from, by provider (the upstream
// clients in backend/src/services): one line each on what is read.
const SOURCES = [
  {
    name: 'The RuneScape Wiki',
    // The wiki's main page, in the canonical pageUrl form: every rendered
    // runescape.wiki anchor must be a page address (e2e/link-check.js).
    href: 'https://runescape.wiki/w/RuneScape%20Wiki',
    description: 'Guide and live prices, the item catalogue, methods, guides, shop stock and drop tables.',
    attribution: true
  },
  {
    name: 'Weird Gloop',
    href: 'https://weirdgloop.org/',
    description: 'Ninety days of price history for every item, and the six market indexes.'
  },
  {
    name: 'Jagex',
    href: 'https://www.runescape.com/',
    description: 'The Grand Exchange’s category list, the news feed, and a character’s levels and quests when one is imported.'
  }
];

// A layout's preview: the same page drawn three ways, from the surface tokens
// only (Settings.css places the blocks). Cards: a hero over a grid of cards.
// Ledger: a band of three tiles over dense rows. Panels: a wide panel and a
// narrow one over three. Decorative — the card's name says which layout it
// is, so the figure is hidden from assistive technology.
const PREVIEW_BLOCKS = { cards: 7, ledger: 8, panels: 5 };

function LayoutPreview({ layout }) {
  return (
    <span className={`settings-preview settings-preview--${layout}`}>
      {Array.from({ length: PREVIEW_BLOCKS[layout] }, (_, index) => (
        <span className="settings-preview-block" key={index} />
      ))}
    </span>
  );
}

// One kind of price: its tile. The value is the age chip of that kind, in the
// chip's one grammar (Live · updated 12:04, Stale · 3 days); an age the
// status cannot give is the em dash, with the chip's own reason beside what
// the kind is (No data yet, Status unavailable). The tiles carry no failure
// flag: the route cannot say which of the three failed, so the header's chip
// carries that warning once and the line under the strip explains it.
function PriceTile({ source, state, status }) {
  const updatedAt = state === 'ready' ? source.updatedAt(status) : null;
  const known = updatedAt !== null && updatedAt !== undefined;
  return (
    <Stat
      label={source.label}
      value={known ? <DataStatus updatedAt={updatedAt} /> : <UnknownFigure />}
      hint={
        <>
          {state === 'error' ? (
            <DataStatus unavailable />
          ) : known ? null : (
            <DataStatus updatedAt={null} />
          )}
          <span>{source.hint}</span>
        </>
      }
    />
  );
}

// The app's status chip for the header: the age of its prices as a whole (the
// newer of the last snapshot and the last live-price fetch), with the failure
// of the last refresh — the chip the sidebar's footer shows, labelled here.
function AppStatusChip() {
  const { state, status } = useMarketStatus();
  if (state === 'loading') return <DataStatusSkeleton />;
  return (
    <DataStatus
      unavailable={state !== 'ready' || status == null}
      updatedAt={statusUpdatedAt(status)}
      failed={Boolean(status?.last_refresh_failed)}
      label="Prices"
    />
  );
}

const COPY_FAILED = 'Could not access the clipboard — select the folder and copy it manually.';

// The data folder's answer belongs to one attempt: kept but never shown once
// a newer request exists, so a retry reads as loading until its own answer
// lands.
const NO_FOLDER = Object.freeze({ attempt: null, status: 'loading', dir: null, error: null });

function Settings() {
  const { layout, setLayout, layouts } = useLayout();
  const { theme, setTheme } = useTheme();

  // The shell's data status: the header's chip and the Prices strip. The
  // archive's coverage rides on the same answer (issue #1475); it is said in
  // words only once it has been read, never before and never on a failed read.
  const { state, status } = useMarketStatus();
  const failed = state === 'ready' && Boolean(status?.last_refresh_failed);
  const archiveCoverage = state === 'ready' ? describeArchiveCoverage(status?.archive) : null;

  // The data folder, read once on mount and again after a retry.
  const [attempt, setAttempt] = useState(0);
  const [folder, setFolder] = useState(NO_FOLDER);
  useEffect(() => {
    let cancelled = false;
    getStorage().then(
      (response) => {
        if (cancelled) return;
        setFolder({
          attempt,
          status: 'ready',
          dir: typeof response.data?.data_dir === 'string' ? response.data.data_dir : null,
          error: null
        });
      },
      (err) => {
        if (cancelled) return;
        console.error('Fetch error:', err);
        setFolder({
          ...NO_FOLDER,
          attempt,
          status: 'error',
          error: getApiErrorMessage(err, 'The data folder could not be read.')
        });
      }
    );
    return () => {
      cancelled = true;
    };
  }, [attempt]);
  const retryFolder = useCallback(() => setAttempt((value) => value + 1), []);
  const folderNow =
    folder.attempt === attempt
      ? folder
      : folder.status === 'ready'
        ? { ...folder, attempt, refreshing: true }
        : NO_FOLDER;
  const dataFolder = folderNow.status === 'ready' ? folderNow.dir : null;

  // The outcome of a copy is said in the field's own lines: "Copied" as a
  // status at the end of the label row, so the hint that says what the
  // folder holds stays; a clipboard that could not be reached is the field's
  // error, never a copy that silently did not happen (ShareLinkField's rule).
  const [copy, setCopy] = useState('idle');

  const handleCopy = async () => {
    if (!dataFolder || copy === 'copying') return;
    setCopy('copying');
    const ok = await copyText(dataFolder);
    setCopy(ok ? 'copied' : 'failed');
  };

  const canCopy = dataFolder !== null && copy !== 'copying';

  return (
    <div className="settings-page">
      <PageHeader
        title="Settings"
        subtitle="How the app looks, how fresh its prices are, and where your data lives."
        meta={<AppStatusChip />}
      />

      <Section
        className="settings-appearance"
        title="Appearance"
        caption="Applied at once, everywhere, and kept by the app window on this machine — not in your data folder."
      >
        <div className="settings-appearance-groups">
          <Fieldset className="settings-theme" label="Theme" hint="The sidebar’s switch does the same.">
            <div className="settings-theme-options">
              <Chip pressed={theme === 'light'} onClick={() => setTheme('light')}>
                Light
              </Chip>
              <Chip pressed={theme === 'dark'} onClick={() => setTheme('dark')}>
                Dark
              </Chip>
            </div>
          </Fieldset>

          <Fieldset className="settings-layout" label="Layout" hint="How every page arranges its content.">
            <div className="settings-layout-options">
              {layouts.map((option) => (
                <ChoiceCard
                  key={option.id}
                  name="layout"
                  value={option.id}
                  checked={layout === option.id}
                  onChange={() => setLayout(option.id)}
                  figure={<LayoutPreview layout={option.id} />}
                  title={option.label}
                  description={option.description}
                  badge={
                    option.id === DEFAULT_LAYOUT ? <Badge variant="gold">Default</Badge> : null
                  }
                />
              ))}
            </div>
          </Fieldset>
        </div>
      </Section>

      <Section
        className="settings-prices"
        title="Prices"
        caption="When each kind of price was last read, and how often the app reads it."
      >
        {state === 'loading' ? (
          <SkeletonStats count={3} label="Loading the prices’ status" />
        ) : (
          <ul className="stat-strip settings-summary" aria-label="The status of each kind of price">
            {PRICE_SOURCES.map((source) => (
              <li key={source.key}>
                <PriceTile source={source} state={state} status={status} />
              </li>
            ))}
          </ul>
        )}

        {failed && (
          <div className="settings-warning">
            <Badge variant="warning">Last refresh failed</Badge>
            <span>
              One of the three could not be read on its last attempt. The ages above are of the
              last good reads; the app tries again on its next refresh.
            </span>
          </div>
        )}
      </Section>

      <Section
        className="settings-storage"
        title="Your data"
        busy={folderNow.status === 'loading'}
        caption="Everything you save is kept in one folder, on this computer."
      >
        <Field
          label="Data folder"
          hint="Saved items, the watchlist, frequent items, collections, your methods and nicknames, the trade log and your character profile."
          error={copy === 'failed' ? COPY_FAILED : null}
          meta={
            copy === 'copied' ? (
              <span role="status">
                <Badge variant="success">Copied</Badge>
              </span>
            ) : null
          }
          action={
            <button
              type="button"
              className="ds-btn"
              aria-label="Copy data folder"
              onClick={handleCopy}
              disabled={!canCopy}
            >
              <CopyIcon size={16} />
              Copy
            </button>
          }
        >
          {dataFolder !== null ? (
            <TextInput
              readOnly
              value={dataFolder}
              // A long path is cut in a narrow panel: the whole of it on hover.
              title={dataFolder}
              onFocus={(event) => event.target.select()}
              spellCheck={false}
            />
          ) : folderNow.status === 'loading' ? (
            <PendingFigure label="Reading the data folder" />
          ) : (
            <UnknownFigure />
          )}
        </Field>

        {folderNow.status === 'error' && (
          <ErrorState message={folderNow.error} onRetry={retryFolder} />
        )}

        {archiveCoverage && (
          <Note className="settings-archive" icon={<BarsIcon size={16} />}>
            {archiveCoverage}
          </Note>
        )}

        <Note className="settings-backup" icon={<FolderIcon size={16} />}>
          To back up, close the app and copy this folder somewhere safe. Put a copy back in the
          same place to restore. Nothing in it leaves this computer: the app only reads public
          game data.
        </Note>
      </Section>

      <Section
        className="settings-sources"
        title="Sources"
        caption="Where the app’s numbers and pages come from. It reads them, and writes to none of them."
      >
        <ul className="settings-source-list">
          {SOURCES.map((source) => (
            <li className="settings-source" key={source.name}>
              <a
                className="settings-source-link"
                href={source.href}
                target="_blank"
                rel="noopener noreferrer"
              >
                {source.name}
                <ExternalLinkIcon size={14} />
              </a>
              <span className="settings-source-description">{source.description}</span>
              {source.attribution && <WikiAttribution className="settings-source-attribution" />}
            </li>
          ))}
        </ul>
      </Section>
    </div>
  );
}

export default Settings;
