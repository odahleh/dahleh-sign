import { createContext, useContext } from 'react';
import type { Locale } from '../shared/types';

export interface Session {
  needs_setup: boolean;
  user: { id: string; name: string; email: string; role: string; has_password: boolean } | null;
  google_enabled: boolean;
  org_name: string;
  default_locale: Locale;
  country_code: string;
  email_enabled: boolean;
}

export const SessionCtx = createContext<{ session: Session; reload: () => Promise<void> }>(null as any);
export const useSession = () => useContext(SessionCtx);
