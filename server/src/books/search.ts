import { determineMode } from '../mode/connectivity.js';

/**
 * Finding books on the web from a topic or a plain-language prompt.
 *
 * The obvious implementation — search the web, fetch retail pages, ask a model
 * to pull titles and prices out of the HTML — was tried and is a bad trade
 * here. Book retailers are exactly the pages that block scrapers, render
 * prices from script, and change markup weekly, so the extraction is slow,
 * expensive, and wrong often enough that a price on screen could not be
 * trusted. A wrong price is worse than no price.
 *
 * The Google Books volumes API answers the same question with the same fields
 * — title, author, description, link, and a real list price — as structured
 * data, in one request, with no key. So that is the source. It is still a live
 * lookup over the network: the results are whatever the web says right now,
 * which is what "search the web for books about X" is asking for.
 *
 * Where a price genuinely is not published, the field is null and the UI says
 * so rather than inventing a number.
 *
 * Two catalogues, in order. Google Books is keyless and therefore rate-limited
 * per IP — it starts returning 429 after a handful of searches, which would
 * leave the page empty for the rest of the session. Open Library has no such
 * limit and covers the same ground apart from price, so it takes over when
 * Google will not answer. A result set without prices beats no result set.
 */

export interface BookResult {
  id: string;
  title: string;
  authors: string[];
  /** A short blurb, trimmed to something readable in a card. */
  intro: string;
  /** Where to read more or buy. */
  url: string | null;
  /** Direct purchase link when the volume is for sale. */
  buyUrl: string | null;
  /** Formatted for display, or null when no price is published. */
  price: string | null;
  thumbnail: string | null;
  publisher: string | null;
  publishedYear: string | null;
  pageCount: number | null;
  categories: string[];
  rating: number | null;
}

const ENDPOINT = 'https://www.googleapis.com/books/v1/volumes';

/**
 * Optional Google Books key.
 *
 * Without one the endpoint runs on a shared anonymous project whose daily
 * quota is exhausted by everybody using it — in practice it answers for a
 * while and then returns 429 for the rest of the day. Prices only exist in
 * this catalogue, so a key is what makes the price column dependable. Set
 * GOOGLE_BOOKS_API_KEY in server/.env to use one.
 */
const GOOGLE_KEY = process.env.GOOGLE_BOOKS_API_KEY?.trim();

/** Long descriptions are a wall in a card; this keeps a sentence or three. */
function blurb(raw: string | undefined, limit = 260): string {
  if (!raw) return '';
  const text = raw
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (text.length <= limit) return text;
  /* Cut at a sentence end where one is near the limit, so the blurb reads as
     finished rather than truncated. */
  const window = text.slice(0, limit + 60);
  const stop = Math.max(window.lastIndexOf('. '), window.lastIndexOf('? '), window.lastIndexOf('! '));
  if (stop > limit * 0.6) return window.slice(0, stop + 1);
  return `${text.slice(0, limit).trimEnd()}…`;
}

function money(sale: any): string | null {
  const p = sale?.retailPrice ?? sale?.listPrice;
  if (!p || typeof p.amount !== 'number') return null;
  try {
    return new Intl.NumberFormat('en', {
      style: 'currency',
      currency: p.currencyCode || 'USD',
      maximumFractionDigits: 2,
    }).format(p.amount);
  } catch {
    return `${p.amount} ${p.currencyCode ?? ''}`.trim();
  }
}

/** Google serves thumbnails over http; the app is https-only in production. */
const secure = (u: string | undefined) => (u ? u.replace(/^http:/, 'https:') : null);

export interface BookSearchOutcome {
  ok: boolean;
  books: BookResult[];
  /** Present when the search could not run, for the UI to show verbatim. */
  error?: string;
  offline?: boolean;
}

/** Open Library: no key, no practical rate limit, no prices. */
async function searchOpenLibrary(q: string, limit: number): Promise<BookSearchOutcome> {
  const fields = [
    'key', 'title', 'author_name', 'first_sentence', 'cover_i',
    'first_publish_year', 'number_of_pages_median', 'subject',
    'ratings_average', 'publisher',
  ].join(',');
  const url =
    `https://openlibrary.org/search.json?q=${encodeURIComponent(q)}` +
    `&limit=${limit}&fields=${fields}`;

  const r = await fetch(url, { signal: AbortSignal.timeout(12_000) });
  if (!r.ok) return { ok: false, books: [], error: `The book catalogue returned ${r.status}.` };

  const j: any = await r.json();
  const docs: any[] = Array.isArray(j.docs) ? j.docs : [];

  const base = docs
    .filter((d) => d.title)
    .map((d): BookResult => ({
      id: String(d.key ?? crypto.randomUUID()),
      title: String(d.title),
      authors: Array.isArray(d.author_name) ? d.author_name : [],
      intro: blurb(Array.isArray(d.first_sentence) ? d.first_sentence[0] : d.first_sentence),
      url: d.key ? `https://openlibrary.org${d.key}` : null,
      buyUrl: null,
      /* Open Library is a catalogue, not a shop. Null means "not published
         here" and the card says so — it never guesses. */
      price: null,
      thumbnail: d.cover_i ? `https://covers.openlibrary.org/b/id/${d.cover_i}-M.jpg` : null,
      publisher: Array.isArray(d.publisher) ? d.publisher[0] ?? null : null,
      publishedYear: d.first_publish_year ? String(d.first_publish_year) : null,
      pageCount: typeof d.number_of_pages_median === 'number' ? d.number_of_pages_median : null,
      categories: Array.isArray(d.subject) ? d.subject.slice(0, 3) : [],
      rating: typeof d.ratings_average === 'number' ? Number(d.ratings_average.toFixed(1)) : null,
    }));

  return { ok: true, books: await withDescriptions(base) };
}

/**
 * Fills in the blurbs the search index does not carry.
 *
 * Open Library's search response only sometimes includes `first_sentence`, so
 * most cards came back reading "No description published for this edition" —
 * technically true of that endpoint, and useless to someone deciding whether
 * to read the book. The per-work record often does have a real description, so
 * it is fetched for the results actually being shown.
 *
 * All at once, with a short timeout, and failures are simply skipped: a slow
 * or missing blurb must never hold up or fail the search itself.
 */
async function withDescriptions(books: BookResult[]): Promise<BookResult[]> {
  const needing = books.filter((b) => !b.intro && b.id.startsWith('/works/'));
  if (!needing.length) return books;

  const found = new Map<string, string>();
  await Promise.all(
    needing.map(async (b) => {
      try {
        const r = await fetch(`https://openlibrary.org${b.id}.json`, {
          signal: AbortSignal.timeout(6_000),
        });
        if (!r.ok) return;
        const j: any = await r.json();
        /* Open Library stores this as either a bare string or {type, value},
           depending on when the record was written. */
        const d = j?.description;
        const text = typeof d === 'string' ? d : d?.value;
        if (typeof text === 'string' && text.trim()) found.set(b.id, blurb(text));
      } catch {
        /* No blurb for this one. The card says so. */
      }
    })
  );

  if (!found.size) return books;
  return books.map((b) => (found.has(b.id) ? { ...b, intro: found.get(b.id)! } : b));
}

export async function searchBooks(query: string, limit = 12): Promise<BookSearchOutcome> {
  const q = query.trim();
  if (!q) return { ok: true, books: [] };

  /* Checked before the request rather than inferring offline from a failed
     fetch: "you are offline" and "the search failed" want different words. */
  const mode = await determineMode();
  if (mode.mode === 'offline') {
    return {
      ok: false,
      books: [],
      offline: true,
      error: 'You are offline, so the web catalogue cannot be searched. Your own library is still here.',
    };
  }

  const url =
    `${ENDPOINT}?q=${encodeURIComponent(q)}` +
    `&maxResults=${Math.min(Math.max(limit, 1), 40)}` +
    '&printType=books&orderBy=relevance' +
    (GOOGLE_KEY ? `&key=${encodeURIComponent(GOOGLE_KEY)}` : '');

  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(12_000) });
    /* 429 is the common one: the keyless quota is per IP and shared. Throwing
       hands off to Open Library below instead of surfacing a rate limit the
       user can do nothing about. */
    if (!r.ok) throw new Error(`Google Books returned ${r.status}`);
    const j: any = await r.json();
    const items: any[] = Array.isArray(j.items) ? j.items : [];

    const books = items
      .map((it): BookResult => {
        const v = it.volumeInfo ?? {};
        const sale = it.saleInfo ?? {};
        return {
          id: String(it.id ?? crypto.randomUUID()),
          title: String(v.title ?? 'Untitled'),
          authors: Array.isArray(v.authors) ? v.authors : [],
          intro: blurb(v.description ?? it.searchInfo?.textSnippet),
          url: v.infoLink ?? v.canonicalVolumeLink ?? null,
          buyUrl: sale.buyLink ?? null,
          price: money(sale),
          thumbnail: secure(v.imageLinks?.thumbnail ?? v.imageLinks?.smallThumbnail),
          publisher: v.publisher ?? null,
          publishedYear: typeof v.publishedDate === 'string' ? v.publishedDate.slice(0, 4) : null,
          pageCount: typeof v.pageCount === 'number' ? v.pageCount : null,
          categories: Array.isArray(v.categories) ? v.categories : [],
          rating: typeof v.averageRating === 'number' ? v.averageRating : null,
        };
      })
      /* A result with no title and no blurb is a catalogue stub — it would
         render as an empty card and tell the reader nothing. */
      .filter((b) => b.title !== 'Untitled' || b.intro);

    /* An empty page from Google is not the same as "no such books" — the
       keyless endpoint also returns 200 with nothing under load. Either way,
       the other catalogue gets a turn before the user is told there is
       nothing. */
    if (books.length) return { ok: true, books };
    return await searchOpenLibrary(q, limit);
  } catch {
    /* Fall through to the other catalogue rather than reporting failure — the
       usual cause is Google's per-IP limit, which says nothing about whether
       the books exist. */
  }

  try {
    return await searchOpenLibrary(q, limit);
  } catch (e) {
    const err = e as Error;
    return {
      ok: false,
      books: [],
      error:
        err.name === 'TimeoutError'
          ? 'The book catalogue took too long to answer. Try again.'
          : `Could not reach the book catalogue. (${err.message})`,
    };
  }
}
