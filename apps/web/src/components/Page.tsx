import { useEffect, useState, type ReactNode } from "react";

export function useDocumentTitle(title: string) {
  useEffect(() => {
    document.title = `${title} · Deskhand`;
  }, [title]);
}

export function PageHeader({
  title,
  kicker,
  children,
}: {
  title: ReactNode;
  kicker?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <header className="page-head">
      <div>
        {kicker ? <p className="page-kicker">{kicker}</p> : null}
        <h1>{title}</h1>
      </div>
      {children ? <div className="page-actions">{children}</div> : null}
    </header>
  );
}

export function Section({ title, children, count }: { title: string; children: ReactNode; count?: number }) {
  return (
    <section className="section">
      <h2>
        {title}
        {count !== undefined ? <span className="section-count">{count}</span> : null}
      </h2>
      {children}
    </section>
  );
}

/** A value that settles `ms` after the last change: search-as-you-type without a request per key. */
export function useDebounced<T>(value: T, ms = 250): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

export function SearchBox({
  value,
  onChange,
  label,
  placeholder,
}: {
  value: string;
  onChange: (v: string) => void;
  label: string;
  placeholder?: string;
}) {
  return (
    <div className="search">
      <label className="sr-only" htmlFor="page-search">
        {label}
      </label>
      <input
        id="page-search"
        type="search"
        value={value}
        placeholder={placeholder ?? label}
        onChange={(e) => onChange(e.target.value)}
        autoComplete="off"
        spellCheck={false}
      />
    </div>
  );
}
