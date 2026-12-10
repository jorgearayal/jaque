// Edge Function «news_fetch»: Noticias de la Comunidad desde feeds RSS/Atom.
// Usa la llave pública + RPCs security-definer (no depende de la service_role key legada,
// que este proyecto de llaves nuevas no honra). La escritura (news_upsert) va protegida
// por el secreto NEWS_SECRET, que se define como secreto de la edge function (no en el repo).
import { createClient } from 'npm:@supabase/supabase-js@2';

const URL = Deno.env.get('SUPABASE_URL')!;
const PUBLISHABLE = 'sb_publishable__bgOmJudBULNSSMh06Lu0w_KgDxSRGh';
const SECRET = Deno.env.get('NEWS_SECRET') || '';
const db = createClient(URL, PUBLISHABLE, { auth: { persistSession: false, autoRefreshToken: false } });

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
};
const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { ...CORS, 'Content-Type': 'application/json' } });

const STALE_MS = 2 * 3600 * 1000;

function decode(s: string): string {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(+n))
    .replace(/&amp;/g, '&');
}
const strip = (s: string) => decode(s).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
function tagOf(xml: string, name: string): string {
  const m = xml.match(new RegExp(`<${name}\\b[^>]*>([\\s\\S]*?)</${name}>`, 'i'));
  return m ? m[1] : '';
}
function linkOf(xml: string): string {
  const a = xml.match(/<link\b[^>]*\brel=["']?alternate["']?[^>]*\bhref=["']([^"']+)["']/i)
    || xml.match(/<link\b[^>]*\bhref=["']([^"']+)["']/i);
  if (a) return a[1];
  const t = tagOf(xml, 'link');
  return t ? decode(t).trim() : '';
}
function parseFeed(text: string) {
  const out: { source?: string; title: string; url: string; summary: string; published_at: string | null }[] = [];
  const blocks = text.match(/<(item|entry)\b[\s\S]*?<\/\1>/gi) || [];
  for (const b of blocks) {
    const title = strip(tagOf(b, 'title'));
    const url = linkOf(b);
    if (!title || !/^https?:\/\//i.test(url)) continue;
    const summary = strip(tagOf(b, 'description') || tagOf(b, 'summary') || tagOf(b, 'content')).slice(0, 220);
    const ds = strip(tagOf(b, 'pubDate') || tagOf(b, 'published') || tagOf(b, 'updated') || tagOf(b, 'dc:date'));
    const d = ds ? new Date(ds) : null;
    out.push({ title: title.slice(0, 200), url, summary, published_at: d && !isNaN(+d) ? d.toISOString() : null });
  }
  return out;
}

async function refresh() {
  const { data: srcs } = await db.rpc('news_feeds');
  const rows: Record<string, unknown>[] = [];
  for (const src of (srcs || []) as { name: string; url: string }[]) {
    try {
      const res = await fetch(src.url, { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; AndesChessBot/1.0; +https://andeschess.cl)', 'Accept': 'application/rss+xml, application/atom+xml, application/xml, text/xml, */*' }, redirect: 'follow' });
      if (!res.ok) continue;
      const text = await res.text();
      for (const it of parseFeed(text).slice(0, 25)) rows.push({ ...it, source: src.name });
    } catch (_e) { /* una fuente mala no rompe al resto */ }
  }
  if (rows.length) await db.rpc('news_upsert', { p: rows, p_secret: SECRET });
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  try {
    const { data: last } = await db.rpc('news_last_fetch');
    const stale = !last || (Date.now() - Date.parse(last as string)) > STALE_MS;
    if (stale) await refresh();
    const { data: items } = await db.rpc('get_news', { p_limit: 40 });
    return json({ items: items || [], refreshed: stale });
  } catch (e) {
    return json({ message: 'Error: ' + (e as Error).message }, 500);
  }
});
