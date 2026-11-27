import React from 'react';
import { useLang } from '../i18n/index.jsx';

export default function BeltBadge({ belt, className = '' }) {
  const { lang } = useLang();
  if (!belt) return null;
  const label = lang === 'bn' ? belt.name_bn || belt.name_en : belt.name_en || belt.name_bn;
  return (
    <span
      className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-medium bg-white/10 text-gray-100 border border-white/15 ${className}`}
    >
      <span
        aria-hidden="true"
        className="w-2.5 h-2.5 rounded-full border border-white/30 shrink-0"
        style={{ backgroundColor: belt.color_hex || '#ffffff' }}
      />
      <span className="truncate">{label}</span>
    </span>
  );
}
