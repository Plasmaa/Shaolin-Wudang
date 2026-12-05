import { useQuery } from '@tanstack/react-query';

/** Current admin's role from the AuthGate `/auth/me` cache: 'owner' (developer) or 'admin' (teacher). */
export function useRole() {
  const { data } = useQuery({ queryKey: ['auth', 'me'], enabled: false });
  return data?.user?.role === 'owner' ? 'owner' : 'admin';
}

export function useIsOwner() {
  return useRole() === 'owner';
}
