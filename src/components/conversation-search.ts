// The search of conversations, the same wherever they are listed (the sidebar, choosing where to attach): a
// conversation is kept when its title holds the words, or one of its messages does (the message's text is searched
// 200 ms after typing stops, and the snippet that matched is given)
import { useEffect, useMemo, useState } from 'preact/hooks';
import type { Conversation } from '../lib/db/schema';
import { searchMessages, type SearchHit } from '../state/conversations';

export interface ConversationSearch {
  /** What is searched for, trimmed and in lower case ('' when nothing is) */
  query: string;
  /** The conversations a message of which matched, by id */
  hits: ReadonlyMap<string, SearchHit>;
}

export function useConversationSearch(q: string): ConversationSearch {
  const [hits, setHits] = useState<ReadonlyMap<string, SearchHit>>(new Map());
  useEffect(() => {
    if (!q.trim()) {
      setHits(new Map());
      return;
    }
    const ctrl = new AbortController();
    const timer = setTimeout(async () => {
      const r = await searchMessages(q, ctrl.signal);
      if (!ctrl.signal.aborted) setHits(new Map(r.map((h) => [h.conversationId, h])));
    }, 200);
    return () => {
      ctrl.abort();
      clearTimeout(timer);
    };
  }, [q]);
  const query = q.trim().toLowerCase();
  // The same object while neither changes, so what is made from it is made again only then
  return useMemo(() => ({ query, hits }), [query, hits]);
}

/** The search keeps the conversation */
export const matches = (s: ConversationSearch, c: Conversation): boolean => !s.query || c.title.toLowerCase().includes(s.query) || s.hits.has(c.id);
