import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import Dexie from 'dexie';
import type { DatabaseStop } from './schema';

// A module of its own for each test: the database it opens stays open for the module's life
let schema: typeof import('./schema');
beforeEach(async () => {
  vi.resetModules();
  schema = await import('./schema');
});

/** What this tab is told, from now on */
function told(): DatabaseStop[] {
  const said: DatabaseStop[] = [];
  schema.onDatabaseStopped((why) => said.push(why));
  return said;
}

describe('the database taken away from this tab', () => {
  it('another tab upgrading it: this tab closes it for good and says so, instead of opening it again with the old code', async () => {
    schema.setDatabaseName('replaced-test');
    await schema.db().open();
    const said = told();
    // A newer version of the app in another tab
    const newer = new Dexie('replaced-test');
    newer.version(schema.db().verno + 1).stores({ conversations: 'id' });
    await newer.open();
    expect(said).toEqual(['replaced']);
    await expect(schema.db().conversations.toArray()).rejects.toThrow();
    newer.close();
  });

  it('the browser closing it (deleting the site data): this tab says so and makes no empty database in its place', async () => {
    schema.setDatabaseName('cleared-test');
    await schema.db().open();
    const said = told();
    // As the browser does when it deletes the site's data while the page holds the database open (fake-indexeddb
    // dispatches only its own events: the handler is called as the browser calls it)
    const idb = schema.db().backendDB();
    idb.onclose?.call(idb, new Event('close'));
    expect(said).toEqual(['cleared']);
    await expect(schema.db().conversations.toArray()).rejects.toThrow();
  });

  it("the app's own close is not taken for the browser's", async () => {
    schema.setDatabaseName('own-close-test');
    await schema.db().open();
    const said = told();
    schema.closeDatabase();
    expect(said).toEqual([]);
  });
});
