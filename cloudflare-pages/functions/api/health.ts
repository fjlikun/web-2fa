import type { Env } from '../env';
import { json } from '../lib/http';

export const onRequestGet: PagesFunction<Env> = async ({ env }) => {
  if (!env.DB) return json(503, { error: 'unconfigured' });
  return json(200, { ok: true, service: 'web-2fa-vault', database: 'd1' });
};
