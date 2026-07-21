import type { ButtonHTMLAttributes, PropsWithChildren, ReactNode } from "react";
import { AlertCircle, CheckCircle2, Inbox, LoaderCircle, RotateCcw } from "lucide-react";
import { titleCase } from "@web/lib/format";

export function PageHeader({
  eyebrow,
  title,
  description,
  actions
}: {
  eyebrow?: string;
  title: string;
  description: string;
  actions?: ReactNode;
}) {
  return (
    <header className="page-header">
      <div className="page-header__copy">
        {eyebrow ? <span className="eyebrow">{eyebrow}</span> : null}
        <h1>{title}</h1>
        <p>{description}</p>
      </div>
      {actions ? <div className="page-header__actions">{actions}</div> : null}
    </header>
  );
}

export function Panel({
  children,
  className = "",
  padding = true
}: PropsWithChildren<{ className?: string; padding?: boolean }>) {
  return <section className={`panel ${padding ? "panel--padded" : ""} ${className}`}>{children}</section>;
}

export function PanelHeader({
  title,
  description,
  action,
  icon
}: {
  title: string;
  description?: string;
  action?: ReactNode;
  icon?: ReactNode;
}) {
  return (
    <div className="panel-header">
      <div className="panel-header__title">
        {icon ? <span className="panel-header__icon">{icon}</span> : null}
        <div>
          <h2>{title}</h2>
          {description ? <p>{description}</p> : null}
        </div>
      </div>
      {action ? <div className="panel-header__action">{action}</div> : null}
    </div>
  );
}

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "secondary" | "ghost" | "danger" | "success";
  size?: "sm" | "md";
  loading?: boolean;
};

export function Button({
  children,
  className = "",
  variant = "secondary",
  size = "md",
  loading = false,
  disabled,
  ...props
}: ButtonProps) {
  return (
    <button
      className={`button button--${variant} button--${size} ${className}`}
      disabled={disabled || loading}
      {...props}
    >
      {loading ? <LoaderCircle className="spin" size={16} /> : null}
      {children}
    </button>
  );
}

export function StatusPill({
  status,
  tone
}: {
  status: string;
  tone?: "neutral" | "success" | "warning" | "danger" | "info" | "purple";
}) {
  const normalized = status.toLowerCase();
  const inferred =
    tone ??
    (normalized.includes("verified") ||
    normalized.includes("passed") ||
    normalized.includes("published") ||
    normalized.includes("active") ||
    normalized.includes("healthy") ||
    normalized.includes("succeeded")
      ? "success"
      : normalized.includes("fail") ||
          normalized.includes("reject") ||
          normalized.includes("disabled") ||
          normalized.includes("error")
        ? "danger"
        : normalized.includes("running") || normalized.includes("generat") || normalized.includes("validat")
          ? "info"
          : normalized.includes("waiting") || normalized.includes("pending") || normalized.includes("unknown")
            ? "warning"
            : "neutral");

  return <span className={`status-pill status-pill--${inferred}`}>{titleCase(status)}</span>;
}

export function LoadingState({ label = "Loading workspace…" }: { label?: string }) {
  return (
    <div className="state-block state-block--compact" role="status">
      <LoaderCircle className="spin" size={24} />
      <div>
        <strong>{label}</strong>
        <span>Fetching the latest state from Morph.</span>
      </div>
    </div>
  );
}

export function EmptyState({
  title,
  description,
  action,
  icon
}: {
  title: string;
  description: string;
  action?: ReactNode;
  icon?: ReactNode;
}) {
  return (
    <div className="empty-state">
      <span className="empty-state__icon">{icon ?? <Inbox size={24} />}</span>
      <h3>{title}</h3>
      <p>{description}</p>
      {action ? <div className="empty-state__action">{action}</div> : null}
    </div>
  );
}

export function ErrorState({
  message,
  onRetry,
  compact = false
}: {
  message: string;
  onRetry?: () => void;
  compact?: boolean;
}) {
  return (
    <div className={`state-block state-block--error ${compact ? "state-block--compact" : ""}`} role="alert">
      <AlertCircle size={22} />
      <div>
        <strong>Couldn’t load this section</strong>
        <span>{message}</span>
      </div>
      {onRetry ? (
        <Button variant="ghost" size="sm" onClick={onRetry}>
          <RotateCcw size={14} /> Retry
        </Button>
      ) : null}
    </div>
  );
}

export function SuccessNotice({ children }: PropsWithChildren) {
  return (
    <div className="inline-notice inline-notice--success">
      <CheckCircle2 size={17} />
      <span>{children}</span>
    </div>
  );
}

export function Field({
  label,
  hint,
  children,
  required
}: PropsWithChildren<{ label: string; hint?: string; required?: boolean }>) {
  return (
    <label className="field">
      <span className="field__label">
        {label}
        {required ? <em>Required</em> : null}
      </span>
      {children}
      {hint ? <span className="field__hint">{hint}</span> : null}
    </label>
  );
}

export function DefinitionList({ items }: { items: Array<{ label: string; value: ReactNode }> }) {
  return (
    <dl className="definition-list">
      {items.map((item) => (
        <div key={item.label}>
          <dt>{item.label}</dt>
          <dd>{item.value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function SegmentedControl<T extends string>({
  value,
  options,
  onChange,
  ariaLabel
}: {
  value: T;
  options: Array<{ value: T; label: string; icon?: ReactNode }>;
  onChange: (value: T) => void;
  ariaLabel: string;
}) {
  return (
    <div className="segmented-control" role="tablist" aria-label={ariaLabel}>
      {options.map((option) => (
        <button
          type="button"
          role="tab"
          aria-selected={value === option.value}
          className={value === option.value ? "is-active" : ""}
          key={option.value}
          onClick={() => onChange(option.value)}
        >
          {option.icon}
          {option.label}
        </button>
      ))}
    </div>
  );
}

