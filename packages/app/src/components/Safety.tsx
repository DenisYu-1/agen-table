import {
  COLORS,
  CONFIRM_WRITES,
  TIER_DEFAULTS,
  TIERS,
  TLS_MODES,
  type Color,
  type ConfirmWrites,
  type Tier,
  type TlsMode,
} from '@agentable/shared';
import { TriangleAlert } from 'lucide-react';
import { useId } from 'react';

export const TIER_NAMES: Record<Tier, string> = { local: 'Local', test: 'Test', staging: 'Staging', production: 'Production' };
const TIER_HELP: Record<Tier, string> = {
  local: 'Your machine or a container.',
  test: 'Wiped by the test suite.',
  staging: 'Shared with the team.',
  production: 'Real customer data.',
};
const COLOR_NAMES: Record<Color, string> = {
  red: 'Red',
  orange: 'Orange',
  yellow: 'Yellow',
  green: 'Green',
  blue: 'Blue',
  violet: 'Violet',
};
const CONFIRM_NAMES: Record<ConfirmWrites, string> = {
  never: 'Never',
  'outside-transactions': 'Outside transactions',
  always: 'Always',
};

/** What the form holds of a Connection's Tier, color and safety. */
export interface Safety {
  tier: Tier;
  /** Empty for none. */
  color: Color | '';
  readOnly: boolean;
  confirmWrites: ConfirmWrites;
  tlsMode: TlsMode;
}

const stricter = <T,>(order: readonly T[], a: T, b: T) => (order.indexOf(a) > order.indexOf(b) ? a : b);

/**
 * The settings under another Tier. Those not in `decided` take its defaults. Those the user decided, now or
 * when the Connection was saved, only ever get stricter: picking a Tier loosens nothing of theirs.
 */
export function withTier(current: Safety, tier: Tier, decided: ReadonlySet<keyof Safety>): Safety {
  const preset = TIER_DEFAULTS[tier];
  return {
    tier,
    color: decided.has('color') ? current.color : preset.color,
    readOnly: preset.readOnly || (decided.has('readOnly') && current.readOnly),
    confirmWrites: decided.has('confirmWrites')
      ? stricter(CONFIRM_WRITES, current.confirmWrites, preset.confirmWrites)
      : preset.confirmWrites,
    tlsMode: decided.has('tlsMode') ? stricter(TLS_MODES, current.tlsMode, preset.tlsMode) : preset.tlsMode,
  };
}

/**
 * The settings with the TLS mode a new Connection starts with, given what its URL asks for, if anything. The
 * URL loosens neither what the user decided nor a Tier that asks for more than `prefer`.
 */
export function withUrlTls(current: Safety, url: TlsMode | undefined, decided: ReadonlySet<keyof Safety>): Safety {
  const preset = TIER_DEFAULTS[current.tier].tlsMode;
  const floor = decided.has('tlsMode') ? current.tlsMode : preset === 'prefer' ? undefined : preset;
  const asked = url ?? (decided.has('tlsMode') ? current.tlsMode : preset);
  return { ...current, tlsMode: floor ? stricter(TLS_MODES, asked, floor) : asked };
}

/** The Tier in words; production also by a warning sign, so that color is not all that marks it. */
export function TierTag({ tier }: { tier: Tier }) {
  return (
    <span className={`tag ${tier}`}>
      {tier === 'production' && <TriangleAlert size={11} strokeWidth={2} aria-hidden />}
      {TIER_NAMES[tier]}
    </span>
  );
}

type Change = <K extends keyof Safety>(field: K, value: Safety[K]) => void;

/** The Tier and color: two rows of a `.frow`. */
export function TierFields({
  safety,
  onTier,
  onChange,
}: {
  safety: Safety;
  onTier: (tier: Tier) => void;
  onChange: Change;
}) {
  return (
    <>
      <span className="lbl" aria-hidden>
        Tier
      </span>
      <div role="group" aria-label="Tier" className="seg justify-self-start">
        {TIERS.map((tier) => (
          <button key={tier} type="button" aria-pressed={safety.tier === tier} onClick={() => onTier(tier)}>
            {TIER_NAMES[tier]}
          </button>
        ))}
      </div>
      <span className="help col-start-2">{TIER_HELP[safety.tier]}</span>
      <span className="lbl" aria-hidden>
        Color
      </span>
      <div role="group" aria-label="Color" className="flex gap-1.5">
        {(['', ...COLORS] as const).map((color) => {
          const name = color ? COLOR_NAMES[color] : 'None';
          return (
            <button
              key={color}
              type="button"
              className="swatch"
              data-color={color || 'none'}
              aria-label={name}
              title={name}
              aria-pressed={safety.color === color}
              onClick={() => onChange('color', color)}
            />
          );
        })}
      </div>
    </>
  );
}

/** The design's Access section: what may be written, and what has to be confirmed. */
export function AccessSection({ safety, tls, onChange }: { safety: Safety; tls: boolean; onChange: Change }) {
  const id = useId();
  return (
    <section className="flex flex-col gap-3">
      <h2 className="h m-0 text-[22px]">Access</h2>
      {safety.tier === 'production' && (
        <p className="banner-warn m-0">
          Production defaults: read-only{tls && ', TLS verify full'} and a confirmation before every write. You can
          loosen them.
        </p>
      )}
      <div className="frow">
        <label className="lbl" htmlFor={id}>
          Read-only
        </label>
        <input
          id={id}
          type="checkbox"
          role="switch"
          className="toggle"
          aria-describedby={`${id}-help`}
          checked={safety.readOnly}
          onChange={(event) => onChange('readOnly', event.target.checked)}
        />
        <span id={`${id}-help`} className="help col-start-2">
          Blocks INSERT, UPDATE, DELETE and DDL for everyone, including you.
        </span>
        <span className="lbl" aria-hidden>
          Confirm writes
        </span>
        <div role="group" aria-label="Confirm before writes" className="seg flex-wrap justify-self-start">
          {CONFIRM_WRITES.map((option) => (
            <button
              key={option}
              type="button"
              disabled={safety.readOnly}
              aria-pressed={safety.confirmWrites === option}
              onClick={() => onChange('confirmWrites', option)}
            >
              {CONFIRM_NAMES[option]}
            </button>
          ))}
        </div>
        <span className="help col-start-2">When you have to confirm your own writes.</span>
      </div>
    </section>
  );
}
