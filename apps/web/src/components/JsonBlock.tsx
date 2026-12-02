import { prettyJson } from "../lib/format";

/** Pretty-printed JSON as text (never HTML), e.g. tool inputs and results. */
export function JsonBlock({ value, label }: { value: unknown; label?: string }) {
  if (value === undefined) return null;
  return (
    <figure className="json">
      {label ? <figcaption className="json-label">{label}</figcaption> : null}
      <pre tabIndex={0}>
        <code>{prettyJson(value)}</code>
      </pre>
    </figure>
  );
}
