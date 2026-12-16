// Tiny in-memory D1 stand-in backed by Node's built-in sqlite, so the worker
// runs its real SQL without wrangler or any npm dependency.
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import worker from '../src/index.js';

const schema = readFileSync(new URL('../schema.sql', import.meta.url), 'utf8');

export function makeEnv(extra = {}) {
  const raw = new DatabaseSync(':memory:');
  raw.exec(schema);

  function statement(sql, params = []) {
    return {
      bind(...next) {
        return statement(sql, next);
      },
      async first() {
        return raw.prepare(sql).get(...params) ?? null;
      },
      async all() {
        return { results: raw.prepare(sql).all(...params) };
      },
      async run() {
        const info = raw.prepare(sql).run(...params);
        return { meta: { changes: Number(info.changes) } };
      }
    };
  }

  const DB = { prepare: sql => statement(sql) };
  return { env: { DB, MAX_PLAYERS: '1000', ...extra }, raw };
}

export async function call(env, path) {
  const res = await worker.fetch(new Request('https://flare-hunt.test' + path), env);
  const text = await res.text();
  return { status: res.status, text, headers: res.headers };
}

export function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

export function rows(raw, sql, ...params) {
  return raw.prepare(sql).all(...params);
}
