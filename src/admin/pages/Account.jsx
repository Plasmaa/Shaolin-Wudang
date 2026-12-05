import React from 'react';
import { useT } from '../i18n/index.jsx';
import { PageHeader } from '../components/ui.jsx';

// Owner tools page: implemented in Unit F.
export default function Account() {
  const t = useT();
  return <PageHeader title={t('nav.ownerTools')} />;
}
