import { useSyncExternalStore } from 'react';
import { useQueryClient } from '@tanstack/react-query';

const ME_KEY = ['auth', 'me'];

/**
 * Current admin's role, read from the AuthGate `/auth/me` cache: 'owner' (developer) or 'admin'
 * (teacher). Subscribes to the query cache instead of registering a query, so global
 * invalidations never try to refetch through this hook.
 */
export function useRole() {
  const qc = useQueryClient();
  const user = useSyncExternalStore(
    (onChange) => qc.getQueryCache().subscribe(onChange),
    () => qc.getQueryData(ME_KEY)?.user ?? null,
  );
  return user?.role === 'owner' ? 'owner' : 'admin';
}

export function useIsOwner() {
  return useRole() === 'owner';
}
