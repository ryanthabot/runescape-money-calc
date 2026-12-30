import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  createItemNickname,
  deleteItemNickname,
  getApiErrorMessage,
  getItemNicknames,
  getStorage,
  renameItemNickname
} from '../api';
import { fromStoredUtc, formatDateLong } from '../dateTime';
import { DEFAULT_LAYOUT, useLayout } from '../context/LayoutContext';
import { useTheme } from '../context/ThemeContext';
import Badge from '../components/Badge';
import ChoiceCard from '../components/ChoiceCard';
import Chip from '../components/Chip';
import ConfirmModal from '../components/ConfirmModal';
import {
  DataStatus,
  DataStatusSkeleton,
  describeArchiveCoverage,
  guidePricesUpdatedAt,
  statusUpdatedAt,
  useMarketStatus
} from '../components/DataStatus';
import DataTable from '../components/DataTable';
import EmptyState from '../components/EmptyState';
import ErrorState from '../components/ErrorState';
import { Field, Fieldset, TextInput } from '../components/FormControls';
import ItemIcon, { itemIconUrl } from '../components/ItemIcon';
import ItemName from '../components/ItemName';
import ItemPicker from '../components/ItemPicker';
import Modal from '../components/Modal';
import Note from '../components/Note';
import PageHeader from '../components/PageHeader';
import PendingFigure from '../components/PendingFigure';
import Section from '../components/Section';
import SkeletonStats from '../components/SkeletonStats';
import Stat from '../components/Stat';
import UnknownFigure from '../components/UnknownFigure';
import { useCataloguePrices } from '../useCataloguePrices';
import { useEditFocus } from '../useEditFocus';
import WikiAttribution from '../components/WikiAttribution';
import {
  CopyIcon,
  ExternalLinkIcon,
  FolderIcon,
  BarsIcon,
  PlusIcon,
  SearchIcon,
  TrashIcon,
  EditIcon
} from '../components/icons';
import { copyText } from '../clipboard';
import '../styles/Settings.css';

// Settings, in the direction (docs/design/direction.md, section 6.21): the
// shared page header with the app's own status chip; then the regions, each
// a Section in its layout's container — Appearance (the theme as two
// press-chips, the layout as three choice cards with a preview each), Prices
// (a strip of three Stats aging each kind of price the app reads), Nicknames
// (the short names the player searches by, issue #533), Your data (the folder
// everything is kept in, with a Copy action, the archive's coverage in words
// and the backup note) and Sources (where the app's numbers come from). The
// page offers no refresh and no interval: the backend exposes neither yet
// (section 6.21), and a control that changes nothing would be a lie. An
// unknown figure is the em dash with its reason, never 0.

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

// ---- Nicknames (issue #533) ----
// The player's own item nicknames: the short names item search and Ctrl+K
// match beside an item's own name (the community's ship with the app, these
// live in the data folder). The list is the shared DataTable; a nickname is
// added through the shared ItemPicker in the shared dialog, renamed in place
// in its row, and removed through the shared danger dialog. The list's answer
// belongs to one attempt, as the data folder's does: a mutation refetch keeps
// the rows on screen while the region is busy, and never shows an older
// attempt's answer over a newer one.

const NO_NICKNAMES = Object.freeze({ attempt: null, status: 'loading', rows: [], error: null });

const NICKNAME_MAX = 200; // parseName's cap, which the PUT and POST answers carry

function NicknamesSection() {
  const rootRef = useRef(null);

  // The list, read once on mount and again after every mutation.
  const [attempt, setAttempt] = useState(0);
  const [list, setList] = useState(NO_NICKNAMES);
  useEffect(() => {
    let cancelled = false;
    getItemNicknames().then(
      (response) => {
        if (cancelled) return;
        setList({
          attempt,
          status: 'ready',
          rows: (response.data && response.data.nicknames) || [],
          error: null
        });
      },
      (err) => {
        if (cancelled) return;
        console.error('Nickname list error:', err);
        setList({
          ...NO_NICKNAMES,
          attempt,
          status: 'error',
          error: getApiErrorMessage(err, 'The nicknames could not be read.')
        });
      }
    );
    return () => {
      cancelled = true;
    };
  }, [attempt]);
  const refresh = useCallback(() => setAttempt((value) => value + 1), []);

  // While a mutation's refetch is out the rows stay on screen and the region
  // says it is busy; before the first answer, and after a failed one, there
  // is nothing to keep.
  const current =
    list.attempt === attempt
      ? list
      : list.status === 'ready'
        ? { ...list, attempt, refreshing: true }
        : NO_NICKNAMES;
  const rows = current.rows;

  // The rows name items by id; their names and wiki pages come from the
  // catalogue, one read for the whole list (the seam Saved and Frequent use).
  const idsKey = rows.map((row) => row.api_item_id).join(',');
  const ids = useMemo(() => (idsKey === '' ? [] : idsKey.split(',')), [idsKey]);
  const {
    prices,
    loading: namesLoading,
    error: namesError,
    retry: retryNames
  } = useCataloguePrices(ids);

  const [notice, setNotice] = useState(null);

  // Adding: the shared picker in the shared dialog, then the name.
  const [adding, setAdding] = useState(null);
  const openAdd = useCallback(
    () => setAdding({ picked: null, nickname: '', saving: false, error: null }),
    []
  );

  // Renaming: one row at a time, edited in place; the focus returns to the
  // row's Rename button when the edit ends.
  const [editing, setEditing] = useState(null);
  useEditFocus(editing ? editing.id : null, rootRef);

  // Removing: the shared danger dialog first.
  const [removing, setRemoving] = useState(null);
  const [removingBusy, setRemovingBusy] = useState(false);

  const canSaveAdd = adding != null && adding.picked != null && adding.nickname.trim() !== '';

  const saveAdd = async () => {
    if (!adding || adding.saving || !canSaveAdd) return;
    setAdding((prev) => (prev ? { ...prev, saving: true, error: null } : prev));
    try {
      await createItemNickname({ api_item_id: adding.picked.id, nickname: adding.nickname.trim() });
      setAdding(null);
      setNotice({ type: 'success', text: `Saved ${adding.nickname.trim()}.` });
      refresh();
    } catch (err) {
      console.error('Nickname save error:', err);
      setAdding((prev) =>
        prev
          ? { ...prev, saving: false, error: getApiErrorMessage(err, 'The nickname could not be saved.') }
          : prev
      );
    }
  };

  const startRename = useCallback((row) => {
    setEditing({ id: row.id, nickname: row.nickname, draft: row.nickname, saving: false, error: null });
  }, []);

  const saveRename = async () => {
    if (!editing || editing.saving) return;
    const nickname = editing.draft.trim();
    if (nickname === '') {
      setEditing((prev) => (prev ? { ...prev, error: 'Enter a nickname' } : prev));
      return;
    }
    setEditing((prev) => (prev ? { ...prev, saving: true, error: null } : prev));
    try {
      await renameItemNickname(editing.id, { nickname });
      setEditing(null);
      setNotice({ type: 'success', text: `Renamed to ${nickname}.` });
      refresh();
    } catch (err) {
      console.error('Nickname rename error:', err);
      setEditing((prev) =>
        prev
          ? { ...prev, saving: false, error: getApiErrorMessage(err, 'The nickname could not be renamed.') }
          : prev
      );
    }
  };

  const confirmRemove = async () => {
    if (!removing || removingBusy) return;
    setRemovingBusy(true);
    try {
      await deleteItemNickname(removing.id);
      setRemoving(null);
      setNotice({ type: 'success', text: `Removed ${removing.nickname}.` });
      refresh();
    } catch (err) {
      console.error('Nickname delete error:', err);
      setRemoving(null);
      setNotice({
        type: 'error',
        text: getApiErrorMessage(err, 'The nickname could not be removed.')
      });
    } finally {
      setRemovingBusy(false);
    }
  };

  const isEditing = (row) => editing !== null && editing.id === row.id;

  const columns = [
    {
      key: 'nickname',
      label: 'Nickname',
      sortable: true,
      card: 'title',
      value: (row) => row.nickname,
      render: (row) =>
        isEditing(row) ? (
          <Field label="Nickname" error={editing.error} className="settings-nickname-edit">
            <TextInput
              autoFocus
              size="sm"
              maxLength={NICKNAME_MAX}
              value={editing.draft}
              onChange={(event) =>
                setEditing((prev) => (prev ? { ...prev, draft: event.target.value, error: null } : prev))
              }
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  saveRename();
                } else if (event.key === 'Escape') {
                  event.preventDefault();
                  setEditing(null);
                }
              }}
            />
          </Field>
        ) : (
          row.nickname
        )
    },
    {
      key: 'item',
      label: 'Item',
      sortable: true,
      card: 'line',
      value: (row) => prices[String(row.api_item_id)]?.name,
      render: (row) => {
        if (namesLoading) return <PendingFigure short />;
        // A failed read knows no name either: it is unknown, not missing.
        if (namesError) return <UnknownFigure />;
        const entry = prices[String(row.api_item_id)];
        if (!entry || !entry.name) {
          // An item the catalogue no longer lists: its id, never a name made up.
          return <span className="rs-none">Item {row.api_item_id}</span>;
        }
        return (
          <>
            <ItemIcon src={itemIconUrl(entry.name)} name={entry.name} className="item-icon" />
            <ItemName name={entry.name} wikiUrl={entry.wiki_url} className="item-name" />
          </>
        );
      }
    },
    {
      key: 'added',
      label: 'Added',
      sortable: true,
      card: 'line',
      value: (row) => fromStoredUtc(row.created_at)?.getTime(),
      render: (row) => {
        const date = fromStoredUtc(row.created_at);
        return date ? formatDateLong(date) : <UnknownFigure />;
      }
    },
    {
      key: 'actions',
      label: 'Actions',
      card: 'actions',
      render: (row) =>
        isEditing(row) ? (
          <span className="rs-row-actions">
            <button
              type="button"
              className="ds-btn ds-btn--sm ds-btn--primary"
              onClick={saveRename}
              disabled={editing.saving}
            >
              {editing.saving && <span className="ds-btn-spinner" aria-hidden="true" />}
              {editing.saving ? 'Saving…' : 'Save'}
            </button>
            <button
              type="button"
              className="ds-btn ds-btn--sm"
              onClick={() => setEditing(null)}
              disabled={editing.saving}
            >
              Cancel
            </button>
          </span>
        ) : (
          <span className="rs-row-actions">
            <button
              type="button"
              className="ds-btn ds-btn--sm"
              data-return-focus={row.id}
              aria-label={`Rename ${row.nickname}`}
              onClick={() => startRename(row)}
            >
              <EditIcon size={16} />
              Rename
            </button>
            <button
              type="button"
              className="ds-btn ds-btn--sm"
              aria-label={`Remove ${row.nickname}`}
              onClick={() => setRemoving(row)}
            >
              <TrashIcon size={16} />
              Remove
            </button>
          </span>
        )
    }
  ];

  const countText = `${rows.length} ${rows.length === 1 ? 'nickname' : 'nicknames'}`;

  return (
    <Section
      className="settings-nicknames"
      title="Nicknames"
      caption="The short names item search and Ctrl+K match beside an item's own name. Yours are kept in your data folder."
      action={
        <button type="button" className="ds-btn ds-btn--primary" onClick={openAdd}>
          <PlusIcon size={16} />
          Add nickname
        </button>
      }
      busy={current.refreshing}
    >
      {notice && (
        <div
          className={notice.type === 'success' ? 'success-message' : 'error-message'}
          role={notice.type === 'success' ? 'status' : 'alert'}
          aria-live={notice.type === 'success' ? 'polite' : 'assertive'}
        >
          {notice.text}
        </div>
      )}

      {namesError && <ErrorState message={namesError} onRetry={retryNames} />}

      <div ref={rootRef}>
        <DataTable
          columns={columns}
          rows={rows}
          rowKey={(row) => row.id}
          caption="Your item nicknames"
          defaultSort={[{ name: 'nickname', direction: 'asc' }]}
          maxSortKeys={1}
          loading={current.status === 'loading'}
          loadingLabel="Loading nicknames"
          error={
            current.status === 'error' ? (
              <ErrorState message={current.error} onRetry={refresh} />
            ) : null
          }
          empty={
            <EmptyState
              icon={SearchIcon}
              title="No nicknames yet"
              hint="Pick an item and give it a short name to find it in search and Ctrl+K."
              actionLabel="Add a nickname"
              onAction={openAdd}
            />
          }
          summary={rows.length > 0 ? <span aria-live="polite">{countText}</span> : null}
        />
      </div>

      {removing !== null && (
        <ConfirmModal
          title="Remove nickname?"
          message={`Search will no longer match ${removing.nickname}. The item keeps its own name, and you can add the short name again.`}
          confirmLabel="Remove"
          busy={removingBusy}
          onConfirm={confirmRemove}
          onCancel={() => setRemoving(null)}
        />
      )}

      {adding !== null && (
        <Modal
          size="lg"
          title="Add a nickname"
          icon={<PlusIcon size={20} />}
          onClose={() => setAdding(null)}
          busy={adding.saving}
        >
          <ItemPicker
            onPick={(item) =>
              setAdding((prev) => (prev ? { ...prev, picked: item, error: null } : prev))
            }
            onClose={() => setAdding(null)}
            selectedId={adding.picked ? adding.picked.id : undefined}
            pickLabel="Choose this item"
            label="Find the item"
          />
          {adding.picked && (
            <div className="settings-nickname-pick">
              <span className="settings-nickname-pick-item">
                <ItemIcon
                  src={itemIconUrl(adding.picked.name)}
                  name={adding.picked.name}
                  className="item-icon"
                />
                <strong>{adding.picked.name}</strong>
              </span>
              <Field
                label="Nickname"
                hint={`The short name you will type to find ${adding.picked.name}.`}
                error={adding.error}
                className="settings-nickname-pick-name"
              >
                <TextInput
                  autoFocus
                  maxLength={NICKNAME_MAX}
                  placeholder="e.g. whip"
                  value={adding.nickname}
                  onChange={(event) =>
                    setAdding((prev) =>
                      prev ? { ...prev, nickname: event.target.value, error: null } : prev
                    )
                  }
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      saveAdd();
                    }
                  }}
                />
              </Field>
              <button
                type="button"
                className="ds-btn ds-btn--primary"
                onClick={saveAdd}
                disabled={adding.saving || !canSaveAdd}
              >
                {adding.saving && <span className="ds-btn-spinner" aria-hidden="true" />}
                {adding.saving ? 'Saving…' : 'Save nickname'}
              </button>
            </div>
          )}
        </Modal>
      )}
    </Section>
  );
}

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
        subtitle="How the app looks, how fresh its prices are, the names you search by, and where your data lives."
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

      <NicknamesSection />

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
