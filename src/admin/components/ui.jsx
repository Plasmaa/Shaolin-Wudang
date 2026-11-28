import React, { useEffect } from 'react';
import { fmtMoney } from '../i18n/index.jsx';
import { usePhoto } from '../offline/photos.js';

const BUTTON_VARIANTS = {
  primary:
    'bg-shaolin-gold text-shaolin-black hover:bg-yellow-500 font-semibold border border-shaolin-gold',
  secondary:
    'bg-shaolin-dark text-white hover:bg-neutral-800 border border-shaolin-gold/30',
  danger:
    'bg-red-600 text-white hover:bg-red-500 border border-red-600 font-semibold',
  ghost:
    'bg-transparent text-gray-300 hover:text-white hover:bg-white/5 border border-transparent',
};

export function Spinner({ size = 'md', className = '' }) {
  const dims = size === 'sm' ? 'w-4 h-4' : size === 'lg' ? 'w-8 h-8' : 'w-6 h-6';
  return (
    <span
      role="status"
      aria-label="Loading"
      className={`inline-block ${dims} border-2 border-shaolin-gold border-t-transparent rounded-full animate-spin ${className}`}
    />
  );
}

export function Button({
  variant = 'primary',
  loading = false,
  disabled = false,
  type = 'button',
  className = '',
  children,
  ...props
}) {
  return (
    <button
      type={type}
      disabled={disabled || loading}
      className={`inline-flex items-center justify-center gap-2 min-h-11 px-4 py-2 rounded-lg text-sm transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
        BUTTON_VARIANTS[variant] || BUTTON_VARIANTS.primary
      } ${className}`}
      {...props}
    >
      {loading && <Spinner size="sm" />}
      {children}
    </button>
  );
}

const inputBase =
  'w-full min-h-11 px-3 py-2 rounded-lg bg-shaolin-black border border-white/15 text-white placeholder-gray-500 focus:outline-none focus:border-shaolin-gold text-sm';

export function Input({ className = '', ...props }) {
  return <input className={`${inputBase} ${className}`} {...props} />;
}

export function Select({ className = '', children, ...props }) {
  return (
    <select className={`${inputBase} ${className}`} {...props}>
      {children}
    </select>
  );
}

export function Textarea({ className = '', rows = 3, ...props }) {
  return <textarea rows={rows} className={`${inputBase} min-h-24 ${className}`} {...props} />;
}

export function Field({ label, error, hint, className = '', children }) {
  return (
    <label className={`block space-y-1.5 ${className}`}>
      {label && <span className="block text-sm font-medium text-gray-200">{label}</span>}
      {children}
      {error ? (
        <span className="block text-xs text-red-400">{error}</span>
      ) : hint ? (
        <span className="block text-xs text-gray-400">{hint}</span>
      ) : null}
    </label>
  );
}

export function Card({ className = '', children }) {
  return (
    <div
      className={`bg-shaolin-dark border border-shaolin-gold/15 rounded-xl p-4 sm:p-5 ${className}`}
    >
      {children}
    </div>
  );
}

const BADGE_TONES = {
  default: 'bg-white/10 text-gray-200 border-white/10',
  gold: 'bg-shaolin-gold/15 text-shaolin-gold border-shaolin-gold/30',
  green: 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30',
  red: 'bg-red-500/15 text-red-400 border-red-500/30',
  yellow: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  blue: 'bg-sky-500/15 text-sky-300 border-sky-500/30',
};

export function Badge({ tone = 'default', className = '', children }) {
  return (
    <span
      className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium border ${
        BADGE_TONES[tone] || BADGE_TONES.default
      } ${className}`}
    >
      {children}
    </span>
  );
}

export function Modal({ open, onClose, title, children, footer }) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e) => {
      if (e.key === 'Escape') onClose?.();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/80"
      role="dialog"
      aria-modal="true"
      aria-label={typeof title === 'string' ? title : undefined}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose?.();
      }}
    >
      <div className="w-full h-full sm:h-auto sm:max-h-[90vh] sm:max-w-lg bg-shaolin-dark border border-shaolin-gold/25 sm:rounded-2xl flex flex-col overflow-hidden">
        <div className="flex items-center justify-between px-4 py-3 border-b border-white/10">
          <h2 className="text-base font-semibold text-white">{title}</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="min-h-11 min-w-11 inline-flex items-center justify-center rounded-lg text-gray-400 hover:text-white hover:bg-white/10 cursor-pointer"
          >
            <i className="fa-solid fa-xmark" />
          </button>
        </div>
        <div className="p-4 overflow-y-auto flex-1">{children}</div>
        {footer && (
          <div className="px-4 py-3 border-t border-white/10 flex justify-end gap-2">
            {footer}
          </div>
        )}
      </div>
    </div>
  );
}

export function EmptyState({ icon = 'fa-solid fa-inbox', title, description, action }) {
  return (
    <div className="text-center py-12 px-4 border border-dashed border-white/15 rounded-xl bg-shaolin-dark/40">
      <div className="w-12 h-12 mx-auto mb-3 rounded-full bg-shaolin-gold/10 text-shaolin-gold flex items-center justify-center text-xl">
        <i className={icon} />
      </div>
      <h3 className="text-base font-semibold text-white">{title}</h3>
      {description && <p className="mt-1 text-sm text-gray-400 max-w-md mx-auto">{description}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function PageHeader({ title, subtitle, actions }) {
  return (
    <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 mb-6">
      <div>
        <h1 className="text-2xl font-bold text-shaolin-gold">{title}</h1>
        {subtitle && <p className="text-sm text-gray-400 mt-0.5">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function ConfirmDialog({
  open,
  onClose,
  onConfirm,
  title,
  message,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  tone = 'danger',
  loading = false,
}) {
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={title}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={loading}>
            {cancelLabel}
          </Button>
          <Button variant={tone} onClick={onConfirm} loading={loading}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      <p className="text-sm text-gray-300">{message}</p>
    </Modal>
  );
}

export function Avatar({ photoUrl, studentId, name = '', size = 'md', className = '' }) {
  const resolvedUrl = usePhoto(studentId, photoUrl);
  const dims =
    size === 'sm' ? 'w-8 h-8 text-xs' : size === 'lg' ? 'w-14 h-14 text-lg' : 'w-10 h-10 text-sm';
  const initials = String(name)
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() || '')
    .join('') || '?';

  if (resolvedUrl) {
    return (
      <img
        src={resolvedUrl}
        alt={name}
        className={`${dims} rounded-full object-cover border border-shaolin-gold/30 shrink-0 ${className}`}
      />
    );
  }
  return (
    <div
      className={`${dims} rounded-full bg-shaolin-gold/15 text-shaolin-gold border border-shaolin-gold/30 font-semibold flex items-center justify-center shrink-0 ${className}`}
    >
      {initials}
    </div>
  );
}

export function MoneyText({ amount = 0, lang = 'en', className = '' }) {
  const num = Number(amount ?? 0);
  const color =
    num > 0 ? 'text-red-400' : num < 0 ? 'text-emerald-400' : 'text-gray-300';
  return <span className={`font-medium tabular-nums ${color} ${className}`}>{fmtMoney(num, lang)}</span>;
}
