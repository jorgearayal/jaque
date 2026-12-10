// Edge Function «news_fetch»: alimenta las Noticias de la Comunidad desde feeds RSS/Atom.
// - Solo se usan titular + resumen corto + enlace + fecha (sin reproducir el artículo).
// - Se auto-limita: solo busca en los feeds si lo guardado tiene más de 2 h; si no, devuelve lo cacheado.
// - Escribe con service role (ignora RLS); las tablas están cerradas a los clientes.
import { createClient } from 'npm:@supabase/supabase-js@2';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
};
const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { ...CORS, 'Content-Type': 'application/json' } });

const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const STALE_MS = 2 * 3600 * 1000;
const KEEP = 80;

function decode(s: string): string {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(+n))
    .replace(/&amp;/g, '&');
}
function strip(s: string): string {
  return decode(s).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}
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
  const out: { title: string; url: string; summary: string; published_at: string | null }[] = [];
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
  const { data: srcs } = await admin.from('news_sources').select('name,url').eq('enabled', true);
  for (const src of srcs || []) {
    try {
      const res = await fetch(src.url, { headers: { 'User-Agent': 'AndesChessBot/1.0 (+https://andeschess.cl)', 'Accept': 'application/rss+xml, application/atom+xml, application/xml, text/xml, */*' } });
      if (!res.ok) continue;
      const text = await res.text();
      const items = parseFeed(text).slice(0, 25);
      if (!items.length) continue;
      const now = new Date().toISOString();
      const rows = items.map((it) => ({ source: src.name, title: it.title, summary: it.summary, url: it.url, published_at: it.published_at, fetched_at: now }));
      await admin.from('news_items').upsert(rows, { onConflict: 'url', ignoreDuplicates: true });
    } catch (_e) { /* una fuente mala no rompe al resto */ }
  }
  const { data: cut } = await admin.from('news_items').select('fetched_at').order('fetched_at', { ascending: false }).range(KEEP, KEEP).maybeSingle();
  if (cut) await admin.from('news_items').delete().lt('fetched_at', (cut as { fetched_at: string }).fetched_at);
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  try {
    const { data: last } = await admin.from('news_items').select('fetched_at').order('fetched_at', { ascending: false }).limit(1).maybeSingle();
    const stale = !last || (Date.now() - Date.parse((last as { fetched_at: string }).fetched_at)) > STALE_MS;
    if (stale) await refresh();
    const { data: items } = await admin.from('news_items')
      .select('source,title,summary,url,published_at')
      .order('published_at', { ascending: false, nullsFirst: false })
      .limit(40);
    return json({ items: items || [], refreshed: stale });
  } catch (e) {
    return json({ message: 'Error: ' + (e as Error).message }, 500);
  }
});
