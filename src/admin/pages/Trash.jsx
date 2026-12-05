import React from 'react';
import { useT } from '../i18n/index.jsx';
import { PageHeader } from '../components/ui.jsx';

// Recycle bin page: implemented in Unit D.
export default function Trash() {
  const t = useT();
  return <PageHeader title={t('nav.trash')} />;
}
