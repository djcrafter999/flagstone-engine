import type { JSX } from 'preact';
import { useState } from 'preact/hooks';
import {
  defaultValue,
  fieldsOf,
  type Json,
  kindOf,
  REF,
  resolveSchema,
  variantIndex,
  variantLabel,
  variantsOf,
} from './json-schema.ts';
import type { JsonSchema } from './model.ts';

export interface FormProps {
  readonly schema: JsonSchema;
  /** The schema whose `$defs` local `$ref`s point into. */
  readonly root: JsonSchema;
  readonly value: unknown;
  readonly onChange: (value: Json | undefined) => void;
  /** IDs a reference field of a content type can name. */
  readonly refs: (type: string) => string[];
  /** Data attribute path of this field, for tests (`/name`, `/stock/0/item`). */
  readonly path: string;
}

const describe = (s: JsonSchema): string | undefined =>
  typeof s['description'] === 'string' ? s['description'] : undefined;

/**
 * A form for a value, generated from its JSON Schema (06-editor.md:
 * generated forms are the default for every content type). Objects,
 * records, arrays, tuples, unions, enums, constants, strings, numbers and
 * booleans; reference fields (`x-flagstone-ref`) are pickers of existing
 * IDs. Anything else falls back to a JSON text field.
 */
export function SchemaForm(props: FormProps): JSX.Element {
  const s = resolveSchema(props.schema, props.root);
  const kind = kindOf(s);
  switch (kind) {
    case 'object':
      return <ObjectForm {...props} schema={s} />;
    case 'record':
      return <RecordForm {...props} schema={s} />;
    case 'array':
      return <ArrayForm {...props} schema={s} />;
    case 'union':
      return <UnionForm {...props} schema={s} />;
    case 'const':
      return <code class="tw-ed-const">{JSON.stringify(s['const'])}</code>;
    case 'enum': {
      const options = s['enum'] as Json[];
      const index = options.findIndex((o) => JSON.stringify(o) === JSON.stringify(props.value));
      return (
        <select
          data-field={props.path}
          value={String(index)}
          onChange={(e) => props.onChange(options[Number(e.currentTarget.value)] ?? null)}
        >
          {index < 0 && <option value="-1">(choose)</option>}
          {options.map((o, i) => (
            <option key={String(i)} value={String(i)}>
              {String(o)}
            </option>
          ))}
        </select>
      );
    }
    case 'string': {
      const ref = s[REF];
      const value = typeof props.value === 'string' ? props.value : '';
      if (typeof ref === 'string') {
        const ids = props.refs(ref);
        return (
          <select
            data-field={props.path}
            data-ref={ref}
            value={value}
            onChange={(e) => props.onChange(e.currentTarget.value)}
          >
            {!ids.includes(value) && (
              <option value={value}>{value === '' ? `(choose ${ref})` : `${value} (missing)`}</option>
            )}
            {ids.map((id) => (
              <option key={id} value={id}>
                {id}
              </option>
            ))}
          </select>
        );
      }
      const long = value.length > 60 || value.includes('\n');
      return long ? (
        <textarea
          data-field={props.path}
          rows={3}
          value={value}
          onInput={(e) => props.onChange(e.currentTarget.value)}
        />
      ) : (
        <input
          data-field={props.path}
          type="text"
          value={value}
          onInput={(e) => props.onChange(e.currentTarget.value)}
        />
      );
    }
    case 'number':
    case 'integer':
      return (
        <input
          data-field={props.path}
          type="number"
          step={kind === 'integer' ? 1 : 'any'}
          value={typeof props.value === 'number' ? String(props.value) : ''}
          placeholder={'default' in s ? String(s['default']) : ''}
          onInput={(e) => {
            const text = e.currentTarget.value;
            props.onChange(text === '' ? undefined : Number(text));
          }}
        />
      );
    case 'boolean':
      return (
        <input
          data-field={props.path}
          type="checkbox"
          checked={typeof props.value === 'boolean' ? props.value : s['default'] === true}
          onChange={(e) => props.onChange(e.currentTarget.checked)}
        />
      );
    case 'null':
      return <code class="tw-ed-const">null</code>;
    case 'tuple':
    case 'any':
      return <JsonField {...props} />;
  }
}

/** Any value as JSON text, applied when it parses. */
function JsonField(props: FormProps): JSX.Element {
  const [text, setText] = useState(JSON.stringify(props.value ?? null));
  const [bad, setBad] = useState(false);
  return (
    <input
      data-field={props.path}
      class={bad ? 'tw-ed-bad' : ''}
      type="text"
      value={text}
      onInput={(e) => {
        const t = e.currentTarget.value;
        setText(t);
        try {
          props.onChange(JSON.parse(t) as Json);
          setBad(false);
        } catch {
          setBad(true);
        }
      }}
    />
  );
}

const asRecord = (v: unknown): Record<string, Json> =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, Json>) : {};

function ObjectForm(props: FormProps): JSX.Element {
  const value = asRecord(props.value);
  const set = (key: string, v: Json | undefined): void => {
    const next = { ...value };
    if (v === undefined) delete next[key];
    else next[key] = v;
    props.onChange(next);
  };
  return (
    <div class="tw-ed-fields">
      {fieldsOf(props.schema).map((f) => {
        const present = f.key in value;
        const help = describe(resolveSchema(f.schema, props.root)) ?? describe(f.schema);
        return (
          <div class="tw-ed-field" key={f.key} data-key={`${props.path}/${f.key}`}>
            <div class="tw-ed-label" title={help}>
              {!f.required && (
                <input
                  type="checkbox"
                  data-toggle={`${props.path}/${f.key}`}
                  checked={present}
                  title={present ? 'Remove this field (use the default)' : 'Set this field'}
                  onChange={(e) =>
                    set(f.key, e.currentTarget.checked ? defaultValue(f.schema, props.root, props.refs) : undefined)
                  }
                />
              )}
              <span class={f.required ? 'tw-ed-required' : ''}>{f.key}</span>
            </div>
            {(present || f.required) && (
              <SchemaForm
                schema={f.schema}
                root={props.root}
                value={value[f.key]}
                refs={props.refs}
                path={`${props.path}/${f.key}`}
                onChange={(v) => set(f.key, v)}
              />
            )}
            {!present && !f.required && help !== undefined && <span class="tw-ed-help">{help}</span>}
          </div>
        );
      })}
    </div>
  );
}

function RecordForm(props: FormProps): JSX.Element {
  const value = asRecord(props.value);
  const anyValue =
    typeof props.schema['additionalProperties'] === 'object' && props.schema['additionalProperties'] !== null
      ? (props.schema['additionalProperties'] as JsonSchema)
      : {};
  // Known keys (a module's map properties) have their own schemas; others take any value.
  const known =
    typeof props.schema['properties'] === 'object' && props.schema['properties'] !== null
      ? (props.schema['properties'] as Record<string, JsonSchema>)
      : {};
  const schemaOf = (key: string): JsonSchema => known[key] ?? anyValue;
  const listId = `${props.path}/keys`;
  const [newKey, setNewKey] = useState('');
  return (
    <div class="tw-ed-fields">
      {Object.entries(value).map(([key, v]) => (
        <div class="tw-ed-field" key={key}>
          <div class="tw-ed-label">
            <span>{key}</span>
            <button
              type="button"
              class="tw-ed-small"
              title="Remove"
              onClick={() => {
                const next = { ...value };
                delete next[key];
                props.onChange(next);
              }}
            >
              x
            </button>
          </div>
          <SchemaForm
            schema={schemaOf(key)}
            root={props.root}
            value={v}
            refs={props.refs}
            path={`${props.path}/${key}`}
            onChange={(nv) => props.onChange({ ...value, [key]: nv ?? null })}
          />
        </div>
      ))}
      <div class="tw-ed-row">
        <input
          type="text"
          placeholder="new key"
          list={listId}
          value={newKey}
          onInput={(e) => setNewKey(e.currentTarget.value)}
        />
        <datalist id={listId}>
          {Object.keys(known)
            .filter((k) => !(k in value))
            .map((k) => (
              <option key={k} value={k} />
            ))}
        </datalist>
        <button
          type="button"
          class="tw-ed-small"
          disabled={newKey === '' || newKey in value}
          onClick={() => {
            props.onChange({ ...value, [newKey]: defaultValue(schemaOf(newKey), props.root, props.refs) });
            setNewKey('');
          }}
        >
          Add
        </button>
      </div>
    </div>
  );
}

function ArrayForm(props: FormProps): JSX.Element {
  const list: Json[] = Array.isArray(props.value) ? (props.value as Json[]) : [];
  const items =
    typeof props.schema['items'] === 'object' && props.schema['items'] !== null
      ? (props.schema['items'] as JsonSchema)
      : {};
  const simple = ['string', 'number', 'integer', 'boolean', 'enum'].includes(kindOf(resolveSchema(items, props.root)));
  const replace = (i: number, v: Json | undefined): void => {
    const next = [...list];
    next[i] = v ?? null;
    props.onChange(next);
  };
  return (
    <div class="tw-ed-array" data-array={props.path}>
      {list.map((item, i) => (
        <div class={simple ? 'tw-ed-item tw-ed-row' : 'tw-ed-item'} key={String(i)}>
          <div class="tw-ed-item-bar">
            <span>{i + 1}</span>
            <button
              type="button"
              class="tw-ed-small"
              title="Move up"
              disabled={i === 0}
              onClick={() => {
                const next = [...list];
                [next[i - 1], next[i]] = [next[i] ?? null, next[i - 1] ?? null];
                props.onChange(next);
              }}
            >
              ^
            </button>
            <button
              type="button"
              class="tw-ed-small"
              title="Remove"
              onClick={() => props.onChange(list.filter((_, j) => j !== i))}
            >
              x
            </button>
          </div>
          <SchemaForm
            schema={items}
            root={props.root}
            value={item}
            refs={props.refs}
            path={`${props.path}/${i}`}
            onChange={(v) => replace(i, v)}
          />
        </div>
      ))}
      <button
        type="button"
        class="tw-ed-small"
        data-add={props.path}
        onClick={() => props.onChange([...list, defaultValue(items, props.root, props.refs)])}
      >
        + Add
      </button>
    </div>
  );
}

function UnionForm(props: FormProps): JSX.Element {
  const variants = variantsOf(props.schema);
  const index = variantIndex(props.schema, props.value, props.root);
  const current = variants[index];
  return (
    <div class="tw-ed-union">
      <select
        data-variant={props.path}
        value={String(index)}
        onChange={(e) => {
          const v = variants[Number(e.currentTarget.value)];
          if (v !== undefined) props.onChange(defaultValue(v, props.root, props.refs));
        }}
      >
        {index < 0 && <option value="-1">(choose)</option>}
        {variants.map((v, i) => (
          <option key={String(i)} value={String(i)}>
            {variantLabel(v, props.root, i)}
          </option>
        ))}
      </select>
      {current !== undefined && kindOf(resolveSchema(current, props.root)) !== 'const' && (
        <SchemaForm {...props} schema={current} />
      )}
    </div>
  );
}
