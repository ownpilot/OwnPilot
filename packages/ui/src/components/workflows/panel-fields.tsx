/**
 * The form fields of the workflow node config panels in ./panels/.
 *
 * A field shows the value it is given and reports every change, so a panel needs
 * no state of its own; the editor makes one undo step of what is typed.
 */

import { useId, useState, type ReactNode } from 'react';
import { Plus, X } from '../icons';
import { TemplateValidator } from './TemplateValidator';
import type { ToolNodeType } from './ToolNode';

// ── Styles ───────────────────────────────────────────────────────────

export const INPUT_CLS =
  'w-full px-3 py-1.5 text-sm bg-bg-primary dark:bg-dark-bg-primary border border-border dark:border-dark-border rounded-md text-text-primary dark:text-dark-text-primary focus:outline-none focus:ring-1 focus:ring-primary';
const MONO_CLS = 'font-mono text-xs';
const LABEL_CLS = 'block text-xs font-medium text-text-muted dark:text-dark-text-muted mb-1';
export const BOX_CLS = 'bg-bg-tertiary dark:bg-dark-bg-tertiary rounded-md overflow-y-auto';
export const LINK_BUTTON_CLS =
  'flex items-center gap-1 py-1 text-[10px] font-medium text-primary hover:text-primary/80 transition-colors';

/** Written out in full, because Tailwind only finds whole class names. */
export const COLORS = {
  amber: {
    tint: 'bg-amber-500/20',
    text: 'text-amber-600 dark:text-amber-400',
    border: 'border-amber-400',
  },
  blue: {
    tint: 'bg-blue-500/20',
    text: 'text-blue-600 dark:text-blue-400',
    border: 'border-blue-400',
  },
  cyan: {
    tint: 'bg-cyan-500/20',
    text: 'text-cyan-600 dark:text-cyan-400',
    border: 'border-cyan-400',
  },
  emerald: {
    tint: 'bg-emerald-500/20',
    text: 'text-emerald-600 dark:text-emerald-400',
    border: 'border-emerald-400',
  },
  indigo: {
    tint: 'bg-indigo-500/20',
    text: 'text-indigo-600 dark:text-indigo-400',
    border: 'border-indigo-400',
  },
  orange: {
    tint: 'bg-orange-500/20',
    text: 'text-orange-600 dark:text-orange-400',
    border: 'border-orange-400',
  },
  purple: {
    tint: 'bg-purple-500/20',
    text: 'text-purple-600 dark:text-purple-400',
    border: 'border-purple-400',
  },
  red: { tint: 'bg-red-500/20', text: 'text-red-600 dark:text-red-400', border: 'border-red-400' },
  sky: { tint: 'bg-sky-500/20', text: 'text-sky-600 dark:text-sky-400', border: 'border-sky-400' },
  teal: {
    tint: 'bg-teal-500/20',
    text: 'text-teal-600 dark:text-teal-400',
    border: 'border-teal-400',
  },
  violet: {
    tint: 'bg-violet-500/20',
    text: 'text-violet-600 dark:text-violet-400',
    border: 'border-violet-400',
  },
  rose: {
    tint: 'bg-rose-500/20',
    text: 'text-rose-600 dark:text-rose-400',
    border: 'border-rose-400',
  },
  yellow: {
    tint: 'bg-yellow-500/20',
    text: 'text-yellow-600 dark:text-yellow-400',
    border: 'border-yellow-400',
  },
};

export type PanelColor = keyof typeof COLORS;

// ── Fields ───────────────────────────────────────────────────────────

interface FieldProps {
  label: ReactNode;
  /** Shown after the label, in a lighter color. */
  hint?: string;
  /** Shown below the field. */
  note?: ReactNode;
}

/** A label above any content; the fields below cover the usual inputs. */
export function Field({
  label,
  hint,
  note,
  htmlFor,
  children,
}: FieldProps & { htmlFor?: string; children: ReactNode }) {
  return (
    <div>
      <label htmlFor={htmlFor} className={LABEL_CLS}>
        {label}
        {hint && (
          <span className="ml-1 font-normal text-text-muted/80 dark:text-dark-text-muted/80">
            ({hint})
          </span>
        )}
      </label>
      {children}
      {note && <p className="mt-1 text-[10px] text-text-muted dark:text-dark-text-muted">{note}</p>}
    </div>
  );
}

interface TextFieldProps extends FieldProps {
  value: string | undefined;
  onChange: (value: string) => void;
  placeholder?: string;
  type?: 'text' | 'password';
  mono?: boolean;
  /** Makes it a text area of this height. */
  rows?: number;
  /** Warns about `{{references}}` to nodes that are not among these. */
  upstreamNodes?: ToolNodeType[];
}

export function TextField({
  value = '',
  onChange,
  placeholder,
  type = 'text',
  mono,
  rows,
  upstreamNodes,
  ...field
}: TextFieldProps) {
  const id = useId();
  const className = `${INPUT_CLS} ${rows ? 'resize-y' : ''} ${mono ? MONO_CLS : ''}`;
  return (
    <Field {...field} htmlFor={id}>
      {rows ? (
        <textarea
          id={id}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          rows={rows}
          spellCheck={!mono}
          placeholder={placeholder}
          className={className}
        />
      ) : (
        <input
          id={id}
          type={type}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          className={className}
        />
      )}
      {upstreamNodes && <TemplateValidator value={value} upstreamNodes={upstreamNodes} />}
    </Field>
  );
}

interface NumberFieldProps extends FieldProps {
  value: number | undefined;
  /** Undefined when the field is empty. */
  onChange: (value: number | undefined) => void;
  placeholder?: string;
  min?: number;
  max?: number;
  step?: number;
}

export function NumberField({
  value,
  onChange,
  placeholder,
  min,
  max,
  step,
  ...field
}: NumberFieldProps) {
  const id = useId();
  // While it is typed, the text can be empty or out of range; the value has a default then.
  const [text, setText] = useState<string>();
  const [shown, setShown] = useState(value);
  if (!Object.is(value, shown)) {
    setShown(value);
    const parsed = text === undefined || text === '' ? undefined : Number(text);
    if (!Object.is(parsed, value)) setText(undefined);
  }
  return (
    <Field {...field} htmlFor={id}>
      <input
        id={id}
        type="number"
        value={text ?? value ?? ''}
        onChange={(e) => {
          setText(e.target.value);
          onChange(e.target.value === '' ? undefined : Number(e.target.value));
        }}
        onBlur={() => setText(undefined)}
        placeholder={placeholder}
        min={min}
        max={max}
        step={step}
        className={INPUT_CLS}
      />
    </Field>
  );
}

export interface Option<T extends string = string> {
  value: T;
  label: string;
}

/** `groupBy` becomes `{ value: 'groupBy', label: 'GroupBy' }`. */
export function toOptions<T extends string>(values: readonly T[]): Option<T>[] {
  return values.map((value) => ({ value, label: value.charAt(0).toUpperCase() + value.slice(1) }));
}

interface SelectFieldProps<T extends string> extends FieldProps {
  value: T;
  onChange: (value: T) => void;
  options: readonly Option<T>[];
}

export function SelectField<T extends string>({
  value,
  onChange,
  options,
  ...field
}: SelectFieldProps<T>) {
  const id = useId();
  return (
    <Field {...field} htmlFor={id}>
      <select
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value as T)}
        className={INPUT_CLS}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </Field>
  );
}

export function CheckboxField({
  label,
  note,
  checked,
  onChange,
}: {
  label: string;
  note?: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <div>
      <label className="flex items-center gap-2 cursor-pointer text-xs font-medium text-text-secondary dark:text-dark-text-secondary">
        <input
          type="checkbox"
          checked={checked}
          onChange={(e) => onChange(e.target.checked)}
          className="w-4 h-4 rounded border-border dark:border-dark-border accent-primary"
        />
        {label}
      </label>
      {note && (
        <p className="mt-1 ml-6 text-[10px] text-text-muted dark:text-dark-text-muted">{note}</p>
      )}
    </div>
  );
}

/** Buttons that fill in a ready-made value. */
export function Presets({
  label,
  presets,
  value,
  onPick,
  color,
}: {
  label: string;
  presets: readonly string[];
  value: string | undefined;
  onPick: (preset: string) => void;
  color: PanelColor;
}) {
  const { tint, border, text } = COLORS[color];
  return (
    <Field label={label}>
      <div className="flex flex-wrap gap-1">
        {presets.map((preset) => (
          <button
            key={preset}
            type="button"
            onClick={() => onPick(preset)}
            className={`px-2 py-0.5 text-[10px] font-mono rounded border transition-colors ${
              value === preset
                ? `${tint} ${border} ${text}`
                : `${BOX_CLS} border-border dark:border-dark-border text-text-muted dark:text-dark-text-muted hover:text-text-secondary`
            }`}
          >
            {preset}
          </button>
        ))}
      </div>
    </Field>
  );
}

export function RemoveButton(props: { title: string; onClick: () => void; disabled?: boolean }) {
  return (
    <button
      type="button"
      aria-label={props.title}
      className="p-1 text-text-muted dark:text-dark-text-muted hover:text-error disabled:opacity-40 disabled:hover:text-text-muted transition-colors shrink-0"
      {...props}
    >
      <X className="w-3.5 h-3.5" />
    </button>
  );
}

/** The two inputs of a row, such as the name and the value of a header. */
export function PairInputs({
  first,
  second,
}: Record<
  'first' | 'second',
  { value: string; onChange: (value: string) => void; placeholder: string }
>) {
  return [first, second].map(({ value, onChange, placeholder }, index) => (
    <input
      key={index}
      type="text"
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder={placeholder}
      aria-label={placeholder}
      className={`${INPUT_CLS} flex-1 min-w-0`}
    />
  ));
}

interface Pair {
  key: string;
  value: string;
}

/** Nodes store a record; older ones may still hold the list of pairs. */
function toPairs(value: Record<string, string> | Pair[] | undefined): Pair[] {
  if (Array.isArray(value)) return value;
  return Object.entries(value ?? {}).map(([key, entry]) => ({ key, value: String(entry ?? '') }));
}

function toRecord(pairs: Pair[]): Record<string, string> {
  return Object.fromEntries(
    pairs.filter((pair) => pair.key.trim()).map((pair) => [pair.key.trim(), pair.value])
  );
}

export function KeyValueField({
  value,
  onChange,
  addLabel,
  keyPlaceholder = 'Key',
  valuePlaceholder = 'Value',
  upstreamNodes,
  ...field
}: FieldProps & {
  value: Record<string, string> | Pair[] | undefined;
  onChange: (value: Record<string, string>) => void;
  addLabel: string;
  keyPlaceholder?: string;
  valuePlaceholder?: string;
  upstreamNodes?: ToolNodeType[];
}) {
  // A row without a name is not stored yet, so the rows live here.
  const [pairs, setPairs] = useState(() => toPairs(value));
  const stored = JSON.stringify(toRecord(toPairs(value)));
  const [shown, setShown] = useState(stored);
  if (stored !== shown) {
    // Changed from outside, such as by undo; an own change is in the rows already.
    setShown(stored);
    if (stored !== JSON.stringify(toRecord(pairs))) setPairs(toPairs(value));
  }

  const change = (next: Pair[]) => {
    setPairs(next);
    onChange(toRecord(next));
  };
  const edit = (index: number, part: Partial<Pair>) =>
    change(pairs.map((pair, i) => (i === index ? { ...pair, ...part } : pair)));

  return (
    <Field {...field}>
      <div className="space-y-1.5">
        {pairs.map((pair, index) => (
          <div key={index}>
            <div className="flex items-center gap-1.5">
              <PairInputs
                first={{
                  value: pair.key,
                  onChange: (key) => edit(index, { key }),
                  placeholder: keyPlaceholder,
                }}
                second={{
                  value: pair.value,
                  onChange: (entry) => edit(index, { value: entry }),
                  placeholder: valuePlaceholder,
                }}
              />
              <RemoveButton
                title="Remove"
                onClick={() => change(pairs.filter((_, i) => i !== index))}
              />
            </div>
            {upstreamNodes && (
              <TemplateValidator value={pair.value} upstreamNodes={upstreamNodes} />
            )}
          </div>
        ))}
        <button
          type="button"
          onClick={() => setPairs([...pairs, { key: '', value: '' }])}
          className={LINK_BUTTON_CLS}
        >
          <Plus className="w-3 h-3" />
          {addLabel}
        </button>
      </div>
    </Field>
  );
}
