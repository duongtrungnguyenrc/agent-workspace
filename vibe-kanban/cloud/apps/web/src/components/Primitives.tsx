import type { ReactNode } from 'react';

export const Panel = ({
  title,
  action,
  children,
}: {
  title: string;
  action?: ReactNode;
  children: ReactNode;
}) => (
  <section className="rounded-xl border border-[var(--color-line)] bg-[var(--color-panel)] p-4">
    <header className="mb-3 flex items-center justify-between gap-3">
      <h2 className="text-sm font-semibold">{title}</h2>
      {action}
    </header>
    {children}
  </section>
);

export const Button = ({
  children,
  onClick,
  variant = 'plain',
  disabled,
  type = 'button',
}: {
  children: ReactNode;
  onClick?: () => void;
  variant?: 'plain' | 'primary' | 'danger';
  disabled?: boolean;
  type?: 'button' | 'submit';
}) => {
  const tone =
    variant === 'primary'
      ? 'bg-[var(--color-accent)] text-white border-transparent'
      : variant === 'danger'
        ? 'border-rose-400 text-rose-600'
        : 'border-[var(--color-line)]';

  return (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled}
      className={`rounded-lg border px-3 py-1.5 text-sm transition disabled:opacity-50 ${tone}`}
    >
      {children}
    </button>
  );
};

export const Field = ({
  label,
  value,
  onChange,
  type = 'text',
  placeholder,
  required,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  type?: string;
  placeholder?: string;
  required?: boolean;
}) => (
  <label className="mb-3 block">
    <span className="mb-1 block text-xs text-[var(--color-muted)]">{label}</span>
    <input
      type={type}
      value={value}
      required={required}
      placeholder={placeholder}
      onChange={(event) => onChange(event.target.value)}
      className="w-full rounded-lg border border-[var(--color-line)] bg-[var(--color-surface)] px-3 py-2 text-sm outline-none focus:border-[var(--color-accent)]"
    />
  </label>
);

export const Row = ({ children }: { children: ReactNode }) => (
  <div className="flex items-center justify-between gap-3 border-b border-[var(--color-line)] py-2 last:border-b-0">
    {children}
  </div>
);

export const Muted = ({ children }: { children: ReactNode }) => (
  <span className="text-xs text-[var(--color-muted)]">{children}</span>
);

export const Empty = ({ children }: { children: ReactNode }) => (
  <p className="py-3 text-xs text-[var(--color-muted)]">{children}</p>
);
