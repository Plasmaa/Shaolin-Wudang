export interface Env {
  DB: D1Database;
  PHOTOS: R2Bucket;
  ASSETS: Fetcher;
}

export type AppEnv = {
  Bindings: Env;
  Variables: {
    userId: number;
    /** 'owner' (the developer) or 'admin' (the teacher). */
    role: 'admin' | 'owner';
    /** sha256 of the current session token, so a password change can keep this session. */
    sessionHash: string;
  };
};
