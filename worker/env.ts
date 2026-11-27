export interface Env {
  DB: D1Database;
  PHOTOS: R2Bucket;
  ASSETS: Fetcher;
}

export type AppEnv = {
  Bindings: Env;
  Variables: {
    userId: number;
  };
};
