// The Riven watch tab (docs/riven-watch-spec.md 1, 2.3): turn watching on, cycle a riven in Warframe, and see the
// current and the new roll side by side, each stat graded with its roll position, both priced on warframe.market,
// with a verdict, the session's cycles and kuva and the roll history. Reading a screenshot (file, Ctrl+V, drop)
// works without the game. The state is store.rivenWatch (riven-watch-flow.js); grades come from watchView().
//
// Colour never carries meaning alone: every grade shows its letter, the better roll says "Better", harmless
// negatives say "harmless", and the roll bars are meters with their value in words.
import { useEffect, useId } from 'react';
import {
  Badge, Body1, Body1Strong, Button, Caption1, Caption1Strong, Dropdown, Link, Menu, MenuItem, MenuList, MenuPopover,
  MenuTrigger, MessageBar, MessageBarActions, MessageBarBody, MessageBarTitle, Option, Spinner, Subtitle2, Switch, Tooltip,
  makeStyles, mergeClasses, tokens,
} from '@fluentui/react-components';
import {
  ArrowClockwiseRegular, ArrowUpRegular, BeakerRegular, BookmarkAddRegular, CheckmarkCircleRegular, ChevronDownRegular,
  ClipboardPasteRegular, DeleteRegular, ErrorCircleRegular, EyeRegular, FolderOpenRegular, ImageRegular, InfoRegular,
  OpenRegular, ScanCameraRegular, ScanTextRegular, WarningRegular,
} from '@fluentui/react-icons';
import { actions } from '../controller.js';
import { useApp } from '../hooks.js';
import { ENGINE_NAMES, canPickEngine, ocrEngines } from '../ocr-engine.js';
import { uf } from '../platform.js';
import { fmtInt } from '../format.js';
import { syncRivenWatch, watchView } from '../riven-watch-flow.js';
import {
  PRICE_NOTE, RANK_CHOICES, SCORE_NOTE, clockText, gradeTone, gradeWords, keptText, platText, priceInfo, rankUsedText,
  sessionText, statusInfo, statsSummary,
} from '../riven-watch-view.js';
import { kuvaCost } from '../../shared/riven-watch.js';
import * as RV from '../../shared/rivens.js';
import { DISPLAY_FONT } from '../theme.js';

const useStyles = makeStyles({
  // The tab panel sits on the layer tone like the Readout, with the same rounded top-left corner.
  panel: {
    flexGrow: 1, minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden',
    backgroundColor: 'var(--uf-layer)', borderTopLeftRadius: tokens.borderRadiusXLarge, outlineStyle: 'none',
  },
  scroll: { flexGrow: 1, minHeight: 0, overflowY: 'auto', overflowX: 'hidden' },
  inner: { maxWidth: '1280px', marginLeft: 'auto', marginRight: 'auto', display: 'flex', flexDirection: 'column', gap: tokens.spacingVerticalL },
  // The control bar: the switch and the status, then the read buttons; the options line under it.
  controls: { display: 'flex', flexDirection: 'column', gap: tokens.spacingVerticalXS },
  controlRow: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: tokens.spacingHorizontalM, minWidth: 0, minHeight: '36px' },
  status: { display: 'flex', alignItems: 'center', gap: tokens.spacingHorizontalXS, minWidth: '200px', flex: '1 1 260px', color: tokens.colorNeutralForeground2 },
  statusText: { overflow: 'hidden', textOverflow: 'ellipsis', minWidth: 0 },
  statusIcon: { flexShrink: 0, fontSize: '16px' },
  ok: { color: tokens.colorStatusSuccessForeground1 },
  warning: { color: tokens.colorStatusWarningForeground1 },
  error: { color: tokens.colorStatusDangerForeground1 },
  off: { color: tokens.colorNeutralForeground3 },
  buttons: { display: 'flex', alignItems: 'center', gap: tokens.spacingHorizontalS, flexShrink: 0 },
  options: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', columnGap: tokens.spacingHorizontalL, rowGap: tokens.spacingVerticalXS, color: tokens.colorNeutralForeground2 },
  option: { display: 'flex', alignItems: 'center', gap: tokens.spacingHorizontalS },
  rank: { minWidth: '112px' },
  muted: { color: tokens.colorNeutralForeground3, margin: 0 },
  infoIcon: { color: tokens.colorNeutralForeground3 },
  // The two rolls side by side; one above the other when the window is zoomed narrow.
  cards: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 400px), 1fr))', gap: tokens.spacingHorizontalL, alignItems: 'stretch' },
  card: {
    display: 'flex', flexDirection: 'column', gap: tokens.spacingVerticalS, minWidth: 0, boxSizing: 'border-box',
    padding: `${tokens.spacingVerticalM} ${tokens.spacingHorizontalL}`, borderRadius: tokens.borderRadiusLarge,
    backgroundColor: tokens.colorNeutralCardBackground, border: `${tokens.strokeWidthThin} solid ${tokens.colorNeutralStroke2}`,
    boxShadow: tokens.shadow2,
  },
  cardBetter: { border: `${tokens.strokeWidthThick} solid ${tokens.colorBrandStroke1}` },
  placeholder: {
    alignItems: 'flex-start', justifyContent: 'center', backgroundColor: 'transparent', boxShadow: 'none',
    border: `${tokens.strokeWidthThin} dashed ${tokens.colorNeutralStroke1}`, color: tokens.colorNeutralForeground2, minHeight: '200px',
  },
  cardHead: { display: 'flex', alignItems: 'center', gap: tokens.spacingHorizontalS, minWidth: 0 },
  eyebrow: { textTransform: 'uppercase', letterSpacing: '0.04em', color: tokens.colorNeutralForeground3 },
  spacer: { flexGrow: 1 },
  title: { display: 'flex', alignItems: 'baseline', flexWrap: 'wrap', columnGap: tokens.spacingHorizontalS, minWidth: 0, margin: 0 },
  titleText: { fontFamily: DISPLAY_FONT, overflowWrap: 'anywhere' },
  overall: { display: 'flex', alignItems: 'center', gap: tokens.spacingHorizontalS, flexShrink: 0 },
  overallText: { display: 'flex', flexDirection: 'column', alignItems: 'flex-end', lineHeight: tokens.lineHeightBase200 },
  score: { fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' },
  // Grade chips: the letter is always there; colour only adds to it. High contrast draws an outline.
  chip: {
    minWidth: '30px', justifyContent: 'center', fontVariantNumeric: 'tabular-nums', fontWeight: tokens.fontWeightSemibold,
    '@media (forced-colors: active)': { border: '1px solid CanvasText' },
  },
  bigChip: { minWidth: '44px', fontSize: tokens.fontSizeBase400 },
  stats: { listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: tokens.spacingVerticalXS },
  stat: {
    display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto 84px', alignItems: 'center', columnGap: tokens.spacingHorizontalM,
    minHeight: '28px',
  },
  statText: { display: 'flex', alignItems: 'baseline', flexWrap: 'wrap', columnGap: tokens.spacingHorizontalXS, minWidth: 0 },
  value: { fontVariantNumeric: 'tabular-nums', fontWeight: tokens.fontWeightSemibold, whiteSpace: 'nowrap' },
  negative: { color: tokens.colorPaletteRedForeground1 },
  tag: { fontWeight: tokens.fontWeightRegular },
  boundary: { color: tokens.colorNeutralForeground3, cursor: 'help', fontVariantNumeric: 'tabular-nums' },
  // The roll position: the track runs from the worst roll (left) to the best (right); the mark is this roll.
  bar: {
    position: 'relative', height: '6px', borderRadius: '3px', backgroundColor: tokens.colorNeutralBackground5,
    '@media (forced-colors: active)': { border: '1px solid CanvasText' },
  },
  barFill: {
    position: 'absolute', top: 0, bottom: 0, left: 0, borderRadius: '3px', backgroundColor: tokens.colorBrandBackground,
    '@media (forced-colors: active)': { backgroundColor: 'Highlight', forcedColorAdjust: 'none' },
  },
  barMark: {
    position: 'absolute', top: '-3px', width: '2px', height: '12px', marginLeft: '-1px', backgroundColor: tokens.colorNeutralForeground1,
    '@media (forced-colors: active)': { backgroundColor: 'CanvasText', forcedColorAdjust: 'none' },
  },
  unread: { display: 'flex', gap: tokens.spacingHorizontalXS, color: tokens.colorStatusWarningForeground1, margin: 0, '& > svg': { flexShrink: 0, marginTop: '2px' } },
  price: {
    display: 'flex', flexDirection: 'column', gap: '2px', paddingTop: tokens.spacingVerticalS, marginTop: 'auto',
    borderTop: `${tokens.strokeWidthThin} solid ${tokens.colorNeutralStroke2}`,
  },
  priceLine: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: tokens.spacingHorizontalS, minHeight: '28px' },
  priceValue: { fontFamily: DISPLAY_FONT, fontSize: tokens.fontSizeBase500, lineHeight: tokens.lineHeightBase500, fontWeight: tokens.fontWeightSemibold, fontVariantNumeric: 'tabular-nums' },
  listings: { listStyle: 'none', margin: 0, padding: 0, fontVariantNumeric: 'tabular-nums', color: tokens.colorNeutralForeground2 },
  linkIcon: { fontSize: '12px', marginLeft: '2px', verticalAlign: 'middle' },
  cardActions: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: tokens.spacingHorizontalS },
  // The empty state: what to do, in three steps.
  guide: {
    display: 'flex', flexDirection: 'column', gap: tokens.spacingVerticalM, padding: tokens.spacingVerticalXL, boxSizing: 'border-box',
    borderRadius: tokens.borderRadiusLarge, backgroundColor: tokens.colorNeutralCardBackground, border: `${tokens.strokeWidthThin} solid ${tokens.colorNeutralStroke2}`,
  },
  guideHead: { display: 'flex', alignItems: 'center', gap: tokens.spacingHorizontalM },
  guideIcon: { fontSize: '32px', color: tokens.colorBrandForeground1, flexShrink: 0 },
  steps: { listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: tokens.spacingVerticalM, counterReset: 'step' },
  step: { display: 'grid', gridTemplateColumns: '28px minmax(0, 1fr)', columnGap: tokens.spacingHorizontalM, alignItems: 'start' },
  stepNumber: {
    width: '24px', height: '24px', borderRadius: '50%', display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
    border: `${tokens.strokeWidthThin} solid ${tokens.colorNeutralStroke1}`, fontWeight: tokens.fontWeightSemibold, fontVariantNumeric: 'tabular-nums',
  },
  stepDone: { color: tokens.colorStatusSuccessForeground1, fontSize: '24px' },
  stepBody: { display: 'flex', flexDirection: 'column', gap: '2px', alignItems: 'flex-start', minWidth: 0 },
  // The session and the roll history.
  session: { display: 'flex', flexDirection: 'column', gap: tokens.spacingVerticalS, minWidth: 0 },
  sessionHead: {
    display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: tokens.spacingHorizontalM, minHeight: '32px',
    borderTop: `${tokens.strokeWidthThin} solid ${tokens.colorNeutralStroke2}`, paddingTop: tokens.spacingVerticalS,
  },
  heading: { margin: 0 },
  sessionLine: { fontVariantNumeric: 'tabular-nums' },
  history: { listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column' },
  historyRow: {
    display: 'grid', gridTemplateColumns: '52px 40px minmax(0, 1fr) 72px 84px 96px', alignItems: 'center', columnGap: tokens.spacingHorizontalM,
    minHeight: '32px', fontVariantNumeric: 'tabular-nums', borderBottom: `${tokens.strokeWidthThin} solid ${tokens.colorNeutralStroke3}`,
  },
  historySummary: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 },
  num: { textAlign: 'right', whiteSpace: 'nowrap' },
  srOnly: { position: 'absolute', width: '1px', height: '1px', overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap', margin: '-1px', padding: 0 },
});

/** Badge colours per grade tone (S solid green, A green tint, B neutral, C warning, F danger, "?" outline). */
const TONE_BADGE = {
  top: { appearance: 'filled', color: 'success' },
  good: { appearance: 'tint', color: 'success' },
  mid: { appearance: 'tint', color: 'informative' },
  low: { appearance: 'tint', color: 'warning' },
  bad: { appearance: 'tint', color: 'danger' },
  unknown: { appearance: 'outline', color: 'informative' },
};

// The tier is about which stats the riven has (the score); the letter is how well they rolled.
const TIER_WORDS = { great: 'Great stats', good: 'Good stats', ok: 'OK stats', bad: 'Poor stats' };
const SELLER_STATUS = { ingame: 'in game', online: 'online', offline: 'offline' };

/** Re-render on the slices watchView() reads; it is memoised, so this costs nothing between changes. */
function useWatchView() {
  useApp(s => s.rivenWatch);
  useApp(s => s.ctx);
  useApp(s => s.build?.weaponName);
  useApp(s => s.rivenTool?.status);
  return watchView();
}

/** A grade letter as a chip; screen readers hear "grade A minus". */
function GradeChip({ grade, big = false, title = null }) {
  const styles = useStyles();
  const letter = grade ?? '?';
  const chip = (
    <Badge
      {...TONE_BADGE[gradeTone(letter)]}
      size={big ? 'extra-large' : 'medium'}
      shape="rounded"
      className={mergeClasses(styles.chip, big && styles.bigChip)}
      data-grade={letter}
    >
      <span aria-hidden="true">{letter}</span>
      <span className={styles.srOnly}>grade {gradeWords(letter)}</span>
    </Badge>
  );
  return title ? <Tooltip content={title} relationship="description">{chip}</Tooltip> : chip;
}

/** An (i) button whose tooltip explains something; reachable by keyboard. */
function InfoButton({ content, label }) {
  const styles = useStyles();
  return (
    <Tooltip content={content} relationship="description">
      <Button size="small" appearance="transparent" icon={<InfoRegular className={styles.infoIcon} />} aria-label={label} />
    </Tooltip>
  );
}

/** A stat's value as the card shows it ("+152.3%", "×0.85", "−41.6%"). */
const valueText = (key, effective) => RV.formatEffective(key, RV.rivenStatUnit(key), effective);

/** The roll range in words for the bar's tooltip: worst to best at the rank in use. */
function rangeText(stat, rank) {
  const r = stat.range;
  if (!r) return null;
  const lo = Math.min(Math.abs(r.min), Math.abs(r.max));
  const hi = Math.max(Math.abs(r.min), Math.abs(r.max));
  const fmt = v => valueText(stat.key, stat.negative ? -v : v);
  return stat.negative
    ? `Penalty range at rank ${rank}: ${fmt(hi)} (worst) to ${fmt(lo)} (best). Smaller is better.`
    : `Roll range at rank ${rank}: ${fmt(lo)} (worst) to ${fmt(hi)} (best).`;
}

/** Where the roll sits in its range: a meter from the worst roll (left) to the best (right). */
function RollBar({ stat, rank }) {
  const styles = useStyles();
  if (!Number.isFinite(stat.quality) || stat.outOfRange) return <span aria-hidden="true" />;
  const q = Math.max(0, Math.min(1, stat.quality));
  const pct = Math.round(q * 100);
  const label = stat.label ?? RV.rivenStatLabel(stat.key);
  return (
    <Tooltip content={rangeText(stat, rank) ?? `${pct}% of the way to the best roll`} relationship="description">
      <div
        className={styles.bar}
        role="meter"
        aria-label={`${label} roll position`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct}
        aria-valuetext={`${pct}% of the way from the worst to the best roll`}
      >
        <span className={styles.barFill} style={{ width: `${pct}%` }} />
        <span className={styles.barMark} style={{ left: `${pct}%` }} />
      </div>
    </Tooltip>
  );
}

function StatRow({ stat, rank }) {
  const styles = useStyles();
  const label = stat.label ?? RV.rivenStatLabel(stat.key);
  const tip = stat.outOfRange
    ? `Outside every roll at rank ${rank}: a misread, the wrong rank or the wrong weapon. Check the value, or pick the rank.`
    : `Grade ${stat.grade}: ${Number.isFinite(stat.deviation) ? `${stat.deviation >= 0 ? '+' : '−'}${Math.abs(stat.deviation).toFixed(1)}% from the middle roll` : 'from its roll'}${stat.negative ? ', for a negative a smaller penalty grades higher' : ''}.`;
  return (
    <li className={styles.stat}>
      <span className={styles.statText}>
        <span className={mergeClasses(styles.value, stat.negative && !stat.harmless && styles.negative)}>{valueText(stat.key, stat.effective)}</span>
        <Body1>{label}</Body1>
        {stat.harmless ? (
          <Tooltip content="A harmless negative: it barely matters on most builds, so it counts in the riven's favour." relationship="description">
            <Badge appearance="outline" color="success" size="small" className={styles.tag}>harmless</Badge>
          </Tooltip>
        ) : null}
        {stat.boundary ? (
          <Tooltip content="On a grade boundary: the shown value is rounded, so the roll could be one grade either side." relationship="description">
            <span className={styles.boundary}><span aria-hidden="true">≈</span><span className={styles.srOnly}>(on a grade boundary)</span></span>
          </Tooltip>
        ) : null}
      </span>
      <GradeChip grade={stat.outOfRange ? '?' : stat.grade} title={tip} />
      <RollBar stat={stat} rank={rank} />
    </li>
  );
}

/** The price block of a card: the median ask, the listings, a refresh and the link to warframe.market. */
function PriceBlock({ view, side }) {
  const styles = useStyles();
  const pricesOn = useApp(s => s.rivenWatch.pricesOn);
  const catalog = useApp(s => s.rivenWatch.catalog);
  const info = priceInfo({ pricesOn, entry: view.entry, query: view.query, catalog });
  const loading = info.state === 'loading' || view.entry?.status === 'loading';
  const listings = info.state === 'done' ? (view.entry?.summary?.listings ?? []).slice(0, 3) : [];
  return (
    <div className={styles.price} aria-label="Price on warframe.market" role="group">
      <div className={styles.priceLine}>
        {loading ? <Spinner size="extra-tiny" aria-hidden="true" /> : null}
        <span className={info.state === 'done' ? styles.priceValue : undefined}>{info.text}</span>
        {info.detail ? <Caption1 className={styles.muted}>{info.detail}</Caption1> : null}
        <InfoButton content={PRICE_NOTE} label="About these prices" />
      </div>
      {listings.length ? (
        <ul className={styles.listings} aria-label="Cheapest listings">
          {listings.map((l, i) => (
            <li key={`${l.seller ?? ''}-${i}`}>
              <Caption1>{[platText(l.price), Number.isInteger(l.rank) ? `rank ${l.rank}` : null, Number.isFinite(l.rerolls) ? `${l.rerolls} ${l.rerolls === 1 ? 'reroll' : 'rerolls'}` : null, SELLER_STATUS[l.status] ?? null].filter(Boolean).join(' · ')}</Caption1>
            </li>
          ))}
        </ul>
      ) : null}
      <div className={styles.cardActions}>
        {view.url ? (
          <Link onClick={() => actions.openExternal(view.url)} data-testid={`riven-watch-market-${side}`}>
            Open on warframe.market<OpenRegular className={styles.linkIcon} aria-hidden="true" />
          </Link>
        ) : null}
        {pricesOn && (view.query || catalog?.status === 'error') ? (
          <Tooltip content="Look the price up again" relationship="label">
            <Button size="small" appearance="subtle" icon={<ArrowClockwiseRegular />} disabled={view.entry?.status === 'loading'} onClick={() => actions.refreshRivenWatchPrice(side)} />
          </Tooltip>
        ) : null}
        {!pricesOn ? <Link onClick={() => actions.setRivenWatchPrices(true)}>Turn prices on</Link> : null}
      </div>
    </div>
  );
}

/** One roll: name, overall grade, each stat graded, the price and Save. */
function RollCard({ view, label, testid, better }) {
  const styles = useStyles();
  const headingId = useId();
  const g = view.graded;
  const card = view.card;
  const family = view.riven?.family ?? 'Riven';
  const name = card?.title && card.title.toLowerCase() !== family.toLowerCase() ? card.title : `${family} riven`;
  const meta = [
    `rank ${view.rank}`,
    view.weapon && RV.rivenFamily(view.weapon.name) === family && view.weapon.name !== family ? `read for ${view.weapon.name}` : null,
    Number.isFinite(card?.mr) ? `MR ${card.mr}` : null,
    Number.isFinite(card?.rerolls) ? `${card.rerolls} ${card.rerolls === 1 ? 'reroll' : 'rerolls'}` : null,
  ].filter(Boolean).join(' · ');
  const overallTip = g ? [SCORE_NOTE, ...(g.reasons ?? []).map(r => `${r}.`)].join(' ') : null;
  return (
    <section className={mergeClasses(styles.card, better && styles.cardBetter)} aria-labelledby={headingId} data-testid={testid}>
      <div className={styles.cardHead}>
        <Caption1Strong className={styles.eyebrow} id={headingId}>{label}</Caption1Strong>
        {better ? <Badge appearance="tint" color="brand" icon={<ArrowUpRegular />} data-testid={`${testid}-better`}>Better</Badge> : null}
        <span className={styles.spacer} />
        {g ? (
          <span className={styles.overall}>
            <span className={styles.overallText}>
              <Caption1Strong>{TIER_WORDS[g.tier] ?? 'Overall'}</Caption1Strong>
              <Caption1 className={styles.score}>score {fmtInt(g.score)}</Caption1>
            </span>
            <GradeChip grade={g.grade} big title={overallTip} />
          </span>
        ) : null}
      </div>
      <div className={styles.title}>
        <h3 className={styles.heading}><Subtitle2 className={styles.titleText}>{name}</Subtitle2></h3>
        {meta ? <Caption1 className={styles.muted}>{meta}</Caption1> : null}
      </div>
      {g ? (
        <ul className={styles.stats} aria-label="Stats">
          {g.stats.map(st => <StatRow key={st.key} stat={st} rank={view.rank} />)}
        </ul>
      ) : (
        <>
          <ul className={styles.stats} aria-label="Stats">
            {RV.rivenLines(view.riven).map(l => <li key={l}><Body1>{l}</Body1></li>)}
          </ul>
          <Caption1 as="p" className={styles.unread}>
            <WarningRegular aria-hidden="true" />
            Not graded: the weapon wasn't read. Open a build of this weapon, or read a screenshot that shows FITS IN.
          </Caption1>
        </>
      )}
      {card?.unread?.length ? (
        <Caption1 as="p" className={styles.unread}>
          <WarningRegular aria-hidden="true" />
          Not read: {card.unread.join(', ')}. Read now again, or check the card in game.
        </Caption1>
      ) : null}
      <PriceBlock view={view} side={view.side} />
      <div className={styles.cardActions}>
        <Button size="small" icon={<BookmarkAddRegular />} onClick={() => actions.saveRivenWatchRiven(view.side)} data-focus-id={`riven-watch-save-${view.side}`}>
          Save to my rivens
        </Button>
      </div>
    </section>
  );
}

/** The new roll's place before the first cycle (or after a confirm). */
function NextPlaceholder() {
  const styles = useStyles();
  return (
    <section className={mergeClasses(styles.card, styles.placeholder)} aria-label="New roll" data-testid="riven-watch-card-after-empty">
      <Caption1Strong className={styles.eyebrow}>New roll</Caption1Strong>
      <Body1>Cycle the riven in Warframe: the new roll shows here, graded and priced, next to the current one.</Body1>
    </section>
  );
}

/** The switch, the status line, Read now, Read a screenshot, then the rank and the prices switch. */
function ControlBar() {
  const styles = useStyles();
  const rw = useApp(s => s.rivenWatch);
  const engine = useApp(s => s.ui.ocrEngine);
  const rankLabelId = useId();
  const engineLabelId = useId();
  const info = statusInfo(rw);
  const Icon = { ok: EyeRegular, warning: WarningRegular, error: ErrorCircleRegular }[info.tone];
  const rankValue = rw.rank === 'auto' ? 'auto' : String(rw.rank);
  const rankText = rw.rank === 'auto' ? `Auto (${rw.rankUsed?.rank ?? 8})` : `Rank ${rw.rank}`;
  return (
    <div className={styles.controls}>
      <div className={styles.controlRow}>
        <Switch
          checked={rw.on}
          onChange={(_e, d) => (d.checked ? actions.startRivenWatch() : actions.stopRivenWatch())}
          label="Watch Warframe"
          data-testid="riven-watch-toggle"
          data-focus-id="riven-watch-toggle"
        />
        <div className={styles.status}>
          {info.tone === 'busy' ? <Spinner size="extra-tiny" aria-hidden="true" />
            : Icon ? <Icon className={mergeClasses(styles.statusIcon, styles[info.tone])} aria-hidden="true" /> : null}
          <Caption1 className={styles.statusText} role="status" data-testid="riven-watch-status">{info.text}</Caption1>
          {info.action === 'language' ? <Button size="small" onClick={() => uf.ocr?.openLanguageSettings?.()}>Open language settings</Button> : null}
          {info.action === 'language' && engine === 'windows' && canPickEngine() ? <Button size="small" onClick={() => actions.setOcrEngine('tesseract')}>Use Tesseract</Button> : null}
          {info.action === 'retry' ? <Button size="small" onClick={() => actions.startRivenWatch()}>Retry</Button> : null}
        </div>
        <div className={styles.buttons}>
          <Tooltip content="Read the Warframe window now" relationship="description">
            <Button
              icon={<ScanCameraRegular />}
              disabled={rw.status === 'reading'}
              onClick={() => actions.readRivenWatchNow()}
              data-testid="riven-watch-read-now"
              data-focus-id="riven-watch-read-now"
            >
              Read now
            </Button>
          </Tooltip>
          <Menu positioning="below-end">
            <MenuTrigger disableButtonEnhancement>
              <Button icon={<ImageRegular />} disabled={rw.imageBusy} data-testid="riven-watch-screenshot" data-focus-id="riven-watch-screenshot">
                Read a screenshot <ChevronDownRegular style={{ marginLeft: 4, fontSize: 12 }} aria-hidden="true" />
              </Button>
            </MenuTrigger>
            <MenuPopover>
              <MenuList>
                <MenuItem icon={<FolderOpenRegular />} onClick={() => actions.readRivenWatchImage({ source: 'file' })}>Choose a screenshot file…</MenuItem>
                <MenuItem icon={<ClipboardPasteRegular />} secondaryContent="Ctrl+V" onClick={() => actions.readRivenWatchImage({ source: 'clipboard' })}>Paste screenshot</MenuItem>
              </MenuList>
            </MenuPopover>
          </Menu>
        </div>
      </div>
      <div className={styles.options}>
        <span className={styles.option}>
          <Caption1 as="label" id={rankLabelId}>Riven rank</Caption1>
          <Dropdown
            size="small"
            className={styles.rank}
            aria-labelledby={rankLabelId}
            value={rankText}
            selectedOptions={[rankValue]}
            onOptionSelect={(_e, d) => actions.setRivenWatchRank(d.optionValue === 'auto' ? 'auto' : Number(d.optionValue))}
            data-testid="riven-watch-rank"
            data-focus-id="riven-watch-rank"
          >
            {RANK_CHOICES.map(r => (
              <Option key={String(r)} value={String(r)} text={r === 'auto' ? 'Auto' : `Rank ${r}`}>
                {r === 'auto' ? 'Auto (from the screen)' : `Rank ${r}`}
              </Option>
            ))}
          </Dropdown>
          <Caption1 className={styles.muted} data-testid="riven-watch-rank-used">Grading at {rankUsedText(rw.rankUsed)}</Caption1>
        </span>
        <span className={styles.option}>
          <Switch
            checked={rw.pricesOn}
            onChange={(_e, d) => actions.setRivenWatchPrices(d.checked)}
            label="Prices from warframe.market"
            data-testid="riven-watch-prices"
            data-focus-id="riven-watch-prices"
          />
          <InfoButton content={`${PRICE_NOTE} Only the weapon and the stat names are sent, once per new set of stats.`} label="About prices" />
        </span>
        {canPickEngine() ? (
          <span className={styles.option}>
            <Caption1 as="label" id={engineLabelId}>Read text with</Caption1>
            <Dropdown
              size="small"
              className={styles.rank}
              aria-labelledby={engineLabelId}
              value={ENGINE_NAMES[engine] ?? ''}
              selectedOptions={engine ? [engine] : []}
              onOptionSelect={(_e, d) => actions.setOcrEngine(d.optionValue)}
              data-testid="riven-watch-engine"
              data-focus-id="riven-watch-engine"
            >
              {ocrEngines().map(e => <Option key={e} value={e}>{ENGINE_NAMES[e]}</Option>)}
            </Dropdown>
          </span>
        ) : null}
      </div>
    </div>
  );
}

/** Before any riven is read: the three steps, and the screenshot way in without the game. */
function Guide() {
  const styles = useStyles();
  const on = useApp(s => s.rivenWatch.on);
  const steps = [
    {
      title: 'Turn on Watch Warframe.',
      body: "It reads the Warframe window's pixels on this PC. Nothing is drawn on the game and nothing is uploaded.",
      done: on,
      action: on ? null : <Button size="small" appearance="primary" onClick={() => actions.startRivenWatch()}>Turn on</Button>,
    },
    { title: 'In Warframe, open Mods, choose a riven, then Cycle.', body: 'Warframe in English, windowed or borderless. Tick SHOW RANKED for rank 8 values.' },
    { title: 'Cycle.', body: 'Each new roll is graded stat by stat, priced on warframe.market and set beside the one you have, with a verdict.' },
  ];
  return (
    <section className={styles.guide} aria-labelledby="riven-watch-guide-title" data-testid="riven-watch-empty">
      <div className={styles.guideHead}>
        <ScanTextRegular className={styles.guideIcon} aria-hidden="true" />
        <Subtitle2 as="h2" id="riven-watch-guide-title" className={styles.heading}>Grade and price riven rolls while you cycle</Subtitle2>
      </div>
      <ol className={styles.steps}>
        {steps.map((st, i) => (
          <li key={st.title} className={styles.step}>
            {st.done
              ? <CheckmarkCircleRegular className={styles.stepDone} aria-label="Done" />
              : <span className={styles.stepNumber} aria-hidden="true">{i + 1}</span>}
            <span className={styles.stepBody}>
              <Body1Strong>{st.title}</Body1Strong>
              <Caption1 className={styles.muted}>{st.body}</Caption1>
              {st.action}
            </span>
          </li>
        ))}
      </ol>
      <Caption1 as="p" className={styles.muted}>
        No game running? <Link inline onClick={() => actions.readRivenWatchImage({ source: 'file' })}>Read a screenshot</Link>, paste one with Ctrl+V or drop one here.
      </Caption1>
    </section>
  );
}

/** The verdict under the cards, with Test both in my build. */
function Verdict({ verdict }) {
  return (
    <MessageBar intent={verdict.intent} layout="multiline" data-testid="riven-watch-verdict">
      <MessageBarBody>
        <MessageBarTitle>{verdict.title}</MessageBarTitle>
        {verdict.text}
      </MessageBarBody>
      <MessageBarActions>
        <Tooltip content={verdict.canTest ? 'Opens the riven compare on the open build with both rolls' : verdict.testBlock} relationship="description">
          <Button
            icon={<BeakerRegular />}
            disabledFocusable={!verdict.canTest}
            onClick={() => actions.testRivenWatchInBuild()}
            data-testid="riven-watch-test"
            data-focus-id="riven-watch-test"
          >
            Test both in my build
          </Button>
        </Tooltip>
      </MessageBarActions>
    </MessageBar>
  );
}

/** "This session: 7 cycles · about 9,150 kuva", then the rolls of the session, newest first. */
function Session({ view }) {
  const styles = useStyles();
  const rows = view.history;
  return (
    <section className={styles.session} aria-labelledby="riven-watch-history-title" data-testid="riven-watch-history">
      <div className={styles.sessionHead}>
        <Subtitle2 as="h2" id="riven-watch-history-title" className={styles.heading}>Roll history</Subtitle2>
        <Caption1 className={styles.muted}>newest first</Caption1>
        <span className={styles.spacer} />
        <Body1 className={styles.sessionLine} data-testid="riven-watch-session">{sessionText(view.session)}</Body1>
        <Button
          size="small"
          appearance="subtle"
          icon={<DeleteRegular />}
          disabledFocusable={!rows.length && !view.session?.cycles}
          onClick={() => actions.clearRivenWatchHistory()}
          data-focus-id="riven-watch-clear"
        >
          Clear
        </Button>
      </div>
      {rows.length ? (
        <ol className={styles.history}>
          {rows.map(r => {
            const kuva = r.kuva ?? kuvaCost(r.index);
            return (
              <li key={r.id} className={styles.historyRow}>
                <Caption1 className={styles.muted}>{clockText(r.at)}</Caption1>
                <GradeChip grade={r.graded?.grade ?? '?'} />
                <Body1 className={styles.historySummary} title={statsSummary(r.riven)}>
                  {r.riven?.family ? `${r.riven.family}: ` : ''}{statsSummary(r.riven)}
                </Body1>
                <Caption1 className={styles.num}>{Number.isFinite(r.price) ? `~ ${platText(r.price)}` : '—'}</Caption1>
                <Caption1 className={styles.num}>{keptText(r.kept)}</Caption1>
                <Caption1 className={mergeClasses(styles.num, styles.muted)}>{Number.isFinite(kuva) ? `~ ${fmtInt(kuva)} kuva` : ''}</Caption1>
              </li>
            );
          })}
        </ol>
      ) : (
        <Caption1 as="p" className={styles.muted}>Each cycle read while watching is listed here with its grade, price, the kuva it cost and which roll you kept. Kept until the app closes.</Caption1>
      )}
    </section>
  );
}

/** The Riven watch tab panel. */
export function RivenWatch({ layout }) {
  const styles = useStyles();
  const view = useWatchView();
  useEffect(() => { syncRivenWatch(); }, []);
  const g = layout?.gutter ?? 16;
  const current = view?.current ?? null;
  const next = view?.next ?? null;
  const better = view?.verdict?.better;
  return (
    <section
      className={styles.panel}
      role="tabpanel"
      id="app-panel-riven-watch"
      aria-labelledby="app-tab-riven-watch"
      data-pane="riven-watch"
      data-testid="riven-watch"
    >
      <div className={styles.scroll} data-scroll-region="">
        <div className={styles.inner} style={{ padding: `${g}px` }}>
          <ControlBar />
          {current ? (
            <>
              <div className={styles.cards}>
                <RollCard view={current} label={next ? 'Current roll' : 'Riven read'} testid="riven-watch-card-before" better={better === 'before'} />
                {next ? <RollCard view={next} label="New roll" testid="riven-watch-card-after" better={better === 'after'} /> : <NextPlaceholder />}
              </div>
              {view.verdict ? <Verdict verdict={view.verdict} /> : null}
            </>
          ) : <Guide />}
          {view ? <Session view={view} /> : null}
        </div>
      </div>
    </section>
  );
}
