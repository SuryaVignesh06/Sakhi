/**
 * The source registry: what Sakhi knows about a source before reading it.
 *
 * This is the "knowledge base about sources" from the research spec (§3),
 * kept deliberately as data. It never decides on its own that a page is
 * true — it tells the ranker which publishers are primary for which kind of
 * question, so a statute is preferred over a blog post about the statute and
 * a vendor's changelog over a forum guess about it.
 *
 * Authority is 1–5 and is only ever combined with relevance, sector match and
 * jurisdiction match (§4). A 5 on the wrong jurisdiction still loses.
 */

export type Sector =
  | 'law' | 'tech' | 'security' | 'academic' | 'education' | 'health' | 'finance'
  | 'government' | 'science' | 'standards' | 'climate' | 'energy' | 'agriculture'
  | 'patents' | 'geo' | 'transport' | 'sports' | 'history' | 'business' | 'products'
  | 'news' | 'general';

export type SourceType =
  | 'government_primary' | 'regulator' | 'court' | 'legislation' | 'standard'
  | 'official_docs' | 'official_dataset' | 'peer_reviewed' | 'preprint' | 'academic'
  | 'encyclopedia' | 'news' | 'company' | 'repository' | 'package_registry'
  | 'forum' | 'blog' | 'social' | 'commerce' | 'reference' | 'unknown';

export interface RegistryEntry {
  domain: string;
  type: SourceType;
  authority: 1 | 2 | 3 | 4 | 5;
  sectors: Sector[];
  jurisdiction?: string;
}

const REGISTRY = new Map<string, RegistryEntry>();

function add(type: SourceType, authority: RegistryEntry['authority'], sectors: Sector[], jurisdiction: string | undefined, ...domains: string[]) {
  for (const d of domains) REGISTRY.set(d, { domain: d, type, authority, sectors, jurisdiction });
}

/* ── Law (§6) ─────────────────────────────────────────────────────────── */
add('legislation', 5, ['law', 'government'], 'IN', 'indiacode.nic.in', 'legislative.gov.in', 'egazette.nic.in', 'egazette.gov.in', 'sansad.in', 'lawcommissionofindia.nic.in', 'doj.gov.in');
add('court', 5, ['law'], 'IN', 'sci.gov.in', 'main.sci.gov.in', 'ecourts.gov.in', 'nclt.gov.in', 'ngt.gov.in');
add('regulator', 5, ['law', 'finance'], 'IN', 'rbi.org.in', 'www.rbi.org.in', 'sebi.gov.in', 'irdai.gov.in', 'pfrda.org.in', 'cci.gov.in', 'trai.gov.in', 'cercind.gov.in', 'cic.gov.in');
add('government_primary', 5, ['law', 'finance', 'government'], 'IN', 'incometax.gov.in', 'cbic.gov.in', 'gst.gov.in', 'mca.gov.in', 'epfindia.gov.in', 'esic.gov.in', 'labour.gov.in');
add('legislation', 5, ['law', 'government'], 'US', 'congress.gov', 'govinfo.gov', 'federalregister.gov', 'ecfr.gov');
add('court', 5, ['law'], 'US', 'supremecourt.gov', 'uscourts.gov');
add('regulator', 5, ['law', 'finance'], 'US', 'sec.gov', 'ftc.gov', 'justice.gov', 'finra.org', 'cftc.gov');
add('reference', 4, ['law'], 'US', 'law.cornell.edu');
add('legislation', 5, ['law', 'government'], 'UK', 'legislation.gov.uk', 'parliament.uk');
add('court', 5, ['law'], 'UK', 'supremecourt.uk', 'judiciary.uk');
add('reference', 4, ['law'], 'UK', 'bailii.org');
add('legislation', 5, ['law', 'government'], 'EU', 'eur-lex.europa.eu', 'europa.eu', 'commission.europa.eu', 'edpb.europa.eu');
add('court', 5, ['law'], 'EU', 'curia.europa.eu');
add('government_primary', 5, ['law', 'government'], 'INTL', 'icj-cij.org', 'icc-cpi.int', 'un.org', 'legal.un.org', 'wto.org', 'ilo.org', 'ohchr.org');

/* ── Technology (§7) ──────────────────────────────────────────────────── */
add('standard', 5, ['tech', 'standards'], undefined, 'w3.org', 'whatwg.org', 'ietf.org', 'rfc-editor.org', 'datatracker.ietf.org', 'ecma-international.org', 'tc39.es');
add('official_docs', 5, ['tech'], undefined,
  'developer.mozilla.org', 'docs.python.org', 'docs.oracle.com', 'go.dev', 'rust-lang.org', 'doc.rust-lang.org',
  'learn.microsoft.com', 'developer.apple.com', 'developer.android.com', 'kotlinlang.org', 'isocpp.org', 'en.cppreference.com',
  'docs.aws.amazon.com', 'cloud.google.com', 'docs.digitalocean.com', 'postgresql.org', 'www.postgresql.org', 'dev.mysql.com',
  'mongodb.com', 'redis.io', 'sqlite.org', 'mariadb.org', 'firebase.google.com', 'supabase.com', 'react.dev', 'vuejs.org',
  'angular.dev', 'nextjs.org', 'vite.dev', 'vitejs.dev', 'tailwindcss.com', 'threejs.org', 'nodejs.org', 'typescriptlang.org',
  'pytorch.org', 'tensorflow.org', 'scikit-learn.org', 'keras.io', 'jupyter.org', 'docs.docker.com', 'kubernetes.io',
  'electronjs.org', 'docs.github.com', 'platform.openai.com', 'docs.anthropic.com', 'ai.google.dev', 'huggingface.co',
  'webrtc.org', 'web.dev', 'developer.chrome.com', 'docs.rs', 'deno.com', 'bun.sh', 'svelte.dev', 'expressjs.com', 'fastapi.tiangolo.com', 'djangoproject.com');
add('package_registry', 4, ['tech'], undefined, 'npmjs.com', 'www.npmjs.com', 'pypi.org', 'crates.io', 'mvnrepository.com', 'nuget.org', 'packagist.org', 'rubygems.org');
add('repository', 4, ['tech'], undefined, 'github.com', 'gitlab.com', 'codeberg.org');
add('forum', 3, ['tech'], undefined, 'stackoverflow.com', 'superuser.com', 'serverfault.com', 'unix.stackexchange.com', 'news.ycombinator.com');
add('academic', 4, ['tech', 'academic'], undefined, 'paperswithcode.com', 'kaggle.com');

/* ── Security (§8) ────────────────────────────────────────────────────── */
add('government_primary', 5, ['security'], undefined, 'nvd.nist.gov', 'csrc.nist.gov', 'nist.gov', 'cisa.gov', 'cve.org', 'cert-in.org.in');
add('reference', 5, ['security'], undefined, 'mitre.org', 'attack.mitre.org', 'owasp.org');
add('reference', 4, ['security'], undefined, 'sans.org');

/* ── Scholarly (§9) ───────────────────────────────────────────────────── */
add('reference', 4, ['academic'], undefined, 'openalex.org', 'crossref.org', 'semanticscholar.org', 'scholar.google.com', 'worldcat.org');
add('peer_reviewed', 5, ['academic', 'health'], undefined, 'pubmed.ncbi.nlm.nih.gov', 'pmc.ncbi.nlm.nih.gov', 'ncbi.nlm.nih.gov', 'cochranelibrary.com');
add('official_dataset', 5, ['academic', 'health'], undefined, 'clinicaltrials.gov');
add('preprint', 3, ['academic', 'science', 'tech'], undefined, 'arxiv.org', 'biorxiv.org', 'medrxiv.org', 'ssrn.com');
add('peer_reviewed', 5, ['academic', 'science'], undefined,
  'doaj.org', 'plos.org', 'journals.plos.org', 'frontiersin.org', 'nature.com', 'science.org', 'sciencedirect.com', 'link.springer.com',
  'onlinelibrary.wiley.com', 'tandfonline.com', 'cambridge.org', 'academic.oup.com', 'ieeexplore.ieee.org', 'dl.acm.org', 'thelancet.com', 'nejm.org', 'bmj.com', 'jamanetwork.com');
add('peer_reviewed', 4, ['academic', 'history'], undefined, 'jstor.org', 'muse.jhu.edu', 'philpapers.org');
add('reference', 5, ['academic', 'history'], undefined, 'plato.stanford.edu');

/* ── Education (§10) ──────────────────────────────────────────────────── */
add('government_primary', 5, ['education'], 'IN', 'ncert.nic.in', 'nptel.ac.in', 'swayam.gov.in', 'ugc.gov.in', 'aicte-india.org', 'cbse.gov.in', 'education.gov.in', 'ignou.ac.in');
add('reference', 4, ['education'], undefined, 'ocw.mit.edu', 'openstax.org', 'khanacademy.org', 'edx.org', 'coursera.org', 'futurelearn.com', 'eric.ed.gov', 'geeksforgeeks.org');

/* ── Health (§11) ─────────────────────────────────────────────────────── */
add('government_primary', 5, ['health'], undefined, 'who.int', 'cdc.gov', 'nih.gov', 'fda.gov', 'ema.europa.eu', 'cancer.gov', 'nhs.uk', 'medlineplus.gov');
add('government_primary', 5, ['health'], 'IN', 'icmr.gov.in', 'mohfw.gov.in', 'cdsco.gov.in');
add('reference', 4, ['health'], undefined, 'mayoclinic.org', 'clevelandclinic.org', 'hopkinsmedicine.org');

/* ── Finance & economics (§12) ────────────────────────────────────────── */
add('official_dataset', 5, ['finance'], 'IN', 'nseindia.com', 'bseindia.com', 'amfiindia.com');
add('government_primary', 5, ['finance', 'government'], 'US', 'federalreserve.gov', 'home.treasury.gov', 'bls.gov', 'bea.gov', 'census.gov');
add('official_dataset', 5, ['finance', 'government'], 'INTL', 'bis.org', 'imf.org', 'worldbank.org', 'data.worldbank.org', 'oecd.org', 'data.oecd.org', 'data.un.org', 'ilostat.ilo.org');

/* ── Government & statistics (§13) ────────────────────────────────────── */
add('government_primary', 5, ['government'], 'IN', 'india.gov.in', 'mygov.in', 'pib.gov.in', 'data.gov.in', 'niti.gov.in', 'mospi.gov.in', 'mof.gov.in', 'meity.gov.in', 'morth.nic.in', 'mnre.gov.in', 'moef.gov.in');
add('government_primary', 5, ['government'], 'UK', 'gov.uk', 'ons.gov.uk');
add('government_primary', 5, ['government'], 'US', 'usa.gov', 'whitehouse.gov', 'data.gov');

/* ── Science, climate, energy, agriculture, patents, geo (§14–19) ─────── */
add('government_primary', 5, ['science', 'climate', 'geo'], undefined, 'nasa.gov', 'science.nasa.gov', 'esa.int', 'noaa.gov', 'usgs.gov', 'home.cern', 'cern.ch', 'isro.gov.in', 'earthdata.nasa.gov', 'copernicus.eu', 'bhuvan.nrsc.gov.in');
add('reference', 5, ['science'], undefined, 'royalsociety.org');
add('government_primary', 5, ['climate'], 'INTL', 'ipcc.ch', 'unep.org', 'wmo.int', 'epa.gov');
add('official_dataset', 5, ['energy'], undefined, 'iea.org', 'eia.gov', 'opec.org', 'irena.org', 'energy.gov', 'cea.nic.in', 'powermin.gov.in');
add('government_primary', 5, ['agriculture'], undefined, 'fao.org', 'usda.gov', 'icar.gov.in', 'agmarknet.gov.in', 'farmer.gov.in');
add('government_primary', 5, ['patents'], undefined, 'wipo.int', 'patentscope.wipo.int', 'uspto.gov', 'epo.org', 'worldwide.espacenet.com', 'ipindia.gov.in');
add('reference', 4, ['patents'], undefined, 'patents.google.com');
add('reference', 4, ['geo'], undefined, 'openstreetmap.org');

/* ── Standards bodies (§15) ───────────────────────────────────────────── */
add('standard', 5, ['standards', 'tech'], undefined, 'iso.org', 'iec.ch', 'ieee.org', 'standards.ieee.org', 'astm.org', 'asme.org', 'sae.org', 'bis.gov.in');

/* ── Transport (§20) ──────────────────────────────────────────────────── */
add('regulator', 5, ['transport'], undefined, 'icao.int', 'iata.org', 'dgca.gov.in', 'faa.gov', 'easa.europa.eu', 'transportation.gov', 'nhtsa.gov');
add('reference', 4, ['transport', 'products'], undefined, 'euroncap.com');

/* ── Sports (§21) ─────────────────────────────────────────────────────── */
add('official_dataset', 5, ['sports'], undefined, 'fifa.com', 'uefa.com', 'icc-cricket.com', 'olympics.com', 'nba.com', 'nfl.com', 'formula1.com', 'atptour.com', 'wtatennis.com', 'bcci.tv', 'iplt20.com');
add('reference', 4, ['sports'], undefined, 'espncricinfo.com', 'espn.com');

/* ── History & archives (§22) ─────────────────────────────────────────── */
add('reference', 4, ['history'], undefined, 'archive.org', 'books.google.com', 'loc.gov', 'hathitrust.org', 'gutenberg.org', 'britannica.com');
add('encyclopedia', 3, ['general', 'history', 'science'], undefined, 'en.wikipedia.org', 'wikipedia.org');

/* ── News (§5.4) — authority is about reporting standards, not truth ────── */
add('news', 4, ['news'], undefined, 'reuters.com', 'apnews.com', 'bbc.com', 'bbc.co.uk', 'ft.com', 'economist.com', 'bloomberg.com', 'wsj.com', 'nytimes.com', 'theguardian.com', 'washingtonpost.com', 'npr.org', 'aljazeera.com');
add('news', 4, ['news'], 'IN', 'thehindu.com', 'indianexpress.com', 'hindustantimes.com', 'livemint.com', 'economictimes.indiatimes.com', 'business-standard.com', 'ndtv.com', 'timesofindia.indiatimes.com', 'moneycontrol.com');
add('news', 3, ['news', 'tech'], undefined, 'techcrunch.com', 'theverge.com', 'arstechnica.com', 'wired.com', 'engadget.com', 'zdnet.com', 'venturebeat.com', 'tomshardware.com', 'anandtech.com', '9to5mac.com', '9to5google.com', 'theregister.com', 'infoq.com');
add('news', 3, ['news', 'finance', 'business'], undefined, 'cnbc.com', 'forbes.com', 'fortune.com', 'businessinsider.com', 'marketwatch.com', 'investopedia.com');

/* ── Low-signal classes (§27) ─────────────────────────────────────────── */
add('blog', 2, ['general'], undefined, 'medium.com', 'dev.to', 'hashnode.com', 'substack.com', 'blogspot.com', 'wordpress.com');
add('forum', 2, ['general'], undefined, 'reddit.com', 'www.reddit.com', 'quora.com');
add('commerce', 2, ['products'], undefined, 'amazon.com', 'amazon.in', 'flipkart.com', 'ebay.com', 'bestbuy.com');

/**
 * Pages worth nothing as evidence, whatever the question.
 *
 * Social feeds and video pages extract to a login wall or a player; content
 * farms republish other people's reporting. Skipping them is recorded in the
 * crawl manifest, so the omission is never silent (§51).
 */
const AVOID = [
  'pinterest.', 'facebook.com', 'instagram.com', 'tiktok.com', 'x.com', 'twitter.com', 'threads.net',
  'youtube.com', 'youtu.be', 'linkedin.com/posts', 'scribd.com', 'coursehero.com', 'chegg.com',
  'slideshare.net', 'msn.com', 'yahoo.com/news', 'duckduckgo.com', 'google.com/search', 'bing.com/search',
  'accounts.google.com', 'google.com/url', 'play.google.com', 'apps.apple.com', 'wa.me', 'whatsapp.com', 't.me/',
];

export function isAvoided(url: string): string | null {
  const u = url.toLowerCase();
  const hit = AVOID.find((a) => u.includes(a));
  /* A search engine's or portal's home page is not a source. */
  if (/^https?:\/\/(www\.)?(google|bing|yahoo|duckduckgo)\.[a-z.]+\/?(\?.*)?$/.test(u)) return 'low_value';
  if (hit) return /youtube|youtu\.be|tiktok/.test(hit) ? 'video' : /facebook|instagram|twitter|x\.com|threads|linkedin|pinterest/.test(hit) ? 'social' : 'low_value';
  /* Tag and category archives, print duplicates, tracking redirects (§27). */
  if (/\/(tag|tags|category|categories|author)\/[^/]+\/?$/.test(u)) return 'archive_page';
  if (/[?&](print|output)=(1|true|print)\b/.test(u)) return 'print_duplicate';
  if (/\/(login|signin|sign-in|register|cart|checkout)\b/.test(u)) return 'login_or_commerce';
  return null;
}

export function hostOf(url: string): string {
  try { return new URL(url).hostname.toLowerCase(); } catch { return ''; }
}

/** The registry entry for a host, trying it and each parent domain. */
export function lookup(host: string): RegistryEntry | null {
  let h = host.toLowerCase().replace(/^www\./, '');
  const exact = REGISTRY.get(host.toLowerCase()) ?? REGISTRY.get(h);
  if (exact) return exact;
  /* A parent domain vouches for its subdomains only where the whole domain
     is one publisher's official estate. dictionary.cambridge.org is not a
     peer-reviewed journal because cambridge.org hosts some. */
  const INHERITS = new Set<SourceType>(['government_primary', 'regulator', 'court', 'legislation', 'official_dataset']);
  while (h.includes('.')) {
    h = h.slice(h.indexOf('.') + 1);
    const e = REGISTRY.get(h);
    if (e) return INHERITS.has(e.type) ? e : null;
  }
  return null;
}

export interface SourceProfile {
  type: SourceType;
  authority: number;
  sectors: Sector[];
  jurisdiction?: string;
  /** How the profile was decided — shown in the dossier. */
  basis: 'registry' | 'domain_pattern' | 'unknown';
}

/**
 * What kind of source a URL is, from the registry first and the domain shape
 * second. `.gov.in`, `.nic.in`, `.edu`, `.ac.uk` and friends carry most of
 * the long tail without having to list every ministry and university.
 */
export function profileSource(url: string): SourceProfile {
  const host = hostOf(url);
  const e = lookup(host);
  if (e) return { type: e.type, authority: e.authority, sectors: e.sectors, jurisdiction: e.jurisdiction, basis: 'registry' };

  if (/\.(gov|nic)\.in$/.test(host)) return { type: 'government_primary', authority: 5, sectors: ['government'], jurisdiction: 'IN', basis: 'domain_pattern' };
  if (/\.gov\.uk$/.test(host)) return { type: 'government_primary', authority: 5, sectors: ['government'], jurisdiction: 'UK', basis: 'domain_pattern' };
  if (/\.(gov|mil)$/.test(host)) return { type: 'government_primary', authority: 5, sectors: ['government'], jurisdiction: 'US', basis: 'domain_pattern' };
  if (/\.europa\.eu$/.test(host)) return { type: 'government_primary', authority: 5, sectors: ['government'], jurisdiction: 'EU', basis: 'domain_pattern' };
  if (/\.gov\.[a-z]{2}$|\.gc\.ca$|\.gouv\.fr$/.test(host)) return { type: 'government_primary', authority: 5, sectors: ['government'], basis: 'domain_pattern' };
  if (/\.int$/.test(host)) return { type: 'government_primary', authority: 4, sectors: ['government'], jurisdiction: 'INTL', basis: 'domain_pattern' };
  if (/\.(edu|ac\.in|ac\.uk|edu\.au|ac\.jp)$/.test(host)) return { type: 'academic', authority: 4, sectors: ['academic', 'education'], basis: 'domain_pattern' };
  if (/\.org$/.test(host)) return { type: 'reference', authority: 3, sectors: ['general'], basis: 'domain_pattern' };
  if (/^docs\.|^developer\.|^developers\./.test(host)) return { type: 'official_docs', authority: 4, sectors: ['tech'], basis: 'domain_pattern' };
  return { type: 'unknown', authority: 2, sectors: ['general'], basis: 'unknown' };
}

/** Page-type classification from the URL alone (§26). */
export function pageTypeOf(url: string): string {
  let u: URL;
  try { u = new URL(url); } catch { return 'unknown'; }
  const p = u.pathname.toLowerCase();
  const host = u.hostname.toLowerCase();
  if (p === '/' || p === '') return 'homepage';
  if (/\.pdf$/.test(p)) return 'pdf_document';
  if (host.includes('arxiv.org') || host.includes('rxiv.org')) return 'preprint';
  if (/\/(changelog|releases?|release-notes|whats-new|what-s-new)\b/.test(p)) return 'release_note';
  if (/\/(docs?|documentation|reference|api|manual|guide|guides|learn|tutorial)\b/.test(p) || /^docs\./.test(host)) return 'documentation';
  if (host === 'github.com' && /\/issues\/\d+/.test(p)) return 'issue';
  if (host === 'github.com' && p.split('/').filter(Boolean).length === 2) return 'repository';
  if (/\/(act|acts|section|rules|regulation|notification|circular|gazette)\b/.test(p)) return 'statute_or_regulation';
  if (/\/(judg(e)?ment|opinion|case|cases)\b/.test(p)) return 'judgment';
  if (/\/(press|press-release|pressrelease|newsroom)\b/.test(p)) return 'press_release';
  if (/\/(news|article|story|stories|\d{4}\/\d{2})\b/.test(p)) return 'news';
  if (/\/(blog|posts?)\b/.test(p)) return 'blog';
  if (/\/(questions|forum|thread|t)\//.test(p)) return 'forum';
  if (/\/(dataset|data|statistics|stats)\b/.test(p)) return 'dataset';
  if (/\/(product|dp|p)\//.test(p)) return 'product_page';
  return 'article';
}

/**
 * The strongest domains to point a site-scoped search at for a question.
 *
 * Law in India wants India Code and the Gazette; a React question wants
 * react.dev. These become `site:` queries alongside the open-web ones, which
 * is how primary sources get into the candidate pool even when SEO buries
 * them on a general search (§31).
 */
export function preferredDomains(sectors: Sector[], jurisdiction: string | null, limit = 3): string[] {
  const out: { d: string; score: number }[] = [];
  for (const e of REGISTRY.values()) {
    if (e.domain.startsWith('www.')) continue;
    const overlap = e.sectors.filter((s) => sectors.includes(s)).length;
    if (!overlap) continue;
    if (e.type === 'news' || e.type === 'blog' || e.type === 'forum' || e.type === 'commerce' || e.type === 'package_registry' || e.type === 'repository') continue;
    let score = e.authority + overlap;
    if (jurisdiction) {
      if (e.jurisdiction === jurisdiction) score += 3;
      else if (e.jurisdiction && e.jurisdiction !== 'INTL') score -= 4;
    } else if (e.jurisdiction && e.jurisdiction !== 'INTL') {
      score -= 1;
    }
    out.push({ d: e.domain, score });
  }
  return out.sort((a, b) => b.score - a.score).slice(0, limit).map((x) => x.d);
}

export function authorityLabel(type: SourceType): string {
  return ({
    government_primary: 'Government (primary)', regulator: 'Regulator (primary)', court: 'Court (primary)',
    legislation: 'Legislation (primary)', standard: 'Standard / specification', official_docs: 'Official documentation',
    official_dataset: 'Official data', peer_reviewed: 'Peer-reviewed', preprint: 'Preprint (not peer-reviewed)',
    academic: 'Academic', encyclopedia: 'Encyclopedia', news: 'News report', company: 'Company',
    repository: 'Code repository', package_registry: 'Package registry', forum: 'Forum / community',
    blog: 'Blog', social: 'Social media', commerce: 'Retail listing', reference: 'Reference', unknown: 'Unclassified',
  } as Record<SourceType, string>)[type];
}

export const PRIMARY_TYPES = new Set<SourceType>(['government_primary', 'regulator', 'court', 'legislation', 'standard', 'official_docs', 'official_dataset', 'peer_reviewed']);
