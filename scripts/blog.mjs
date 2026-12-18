// Blog automático do hugocesarpsi.com.br
// 1) busca vídeos novos do YouTube (feed público)
// 2) gera o texto da página (transcrição + IA, se houver chave)
// 3) escreve as páginas em /blog, atualiza sitemap.xml e llms.txt
//
// Uso:  node scripts/blog.mjs
// Teste sem internet:  node scripts/blog.mjs --fixture test/feed.xml

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CONFIG = JSON.parse(fs.readFileSync(path.join(ROOT, "data/config.json"), "utf8"));
const POSTS_FILE = path.join(ROOT, "data/posts.json");
const SITE = CONFIG.site.replace(/\/$/, "");
const args = process.argv.slice(2);
const fixture = args.includes("--fixture") ? args[args.indexOf("--fixture") + 1] : null;

const AUTHOR = {
  name: "Hugo César",
  crp: "CRP 05/79287",
  id: `${SITE}/#hugo`,
};

// ---------- utilidades ----------
const esc = (s = "") =>
  String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const decodeXml = (s = "") =>
  s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");

const slugify = (s) =>
  s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 70)
    .replace(/-+$/, "");

const dateBR = (iso) =>
  new Date(iso).toLocaleDateString("pt-BR", { day: "numeric", month: "long", year: "numeric", timeZone: "America/Sao_Paulo" });

const readPosts = () => JSON.parse(fs.readFileSync(POSTS_FILE, "utf8")).posts;
const writePosts = (posts) => fs.writeFileSync(POSTS_FILE, JSON.stringify({ posts }, null, 2) + "\n");

// ---------- 1) YouTube ----------
async function resolveChannelId() {
  if (CONFIG.youtubeChannelId) return CONFIG.youtubeChannelId;
  const res = await fetch(`https://www.youtube.com/@${CONFIG.youtubeHandle}`, {
    headers: { "Accept-Language": "pt-BR", "User-Agent": "Mozilla/5.0" },
  });
  const html = await res.text();
  const m =
    html.match(/<link rel="canonical" href="https:\/\/www\.youtube\.com\/channel\/(UC[\w-]{22})"/) ||
    html.match(/"channelId":"(UC[\w-]{22})"/) ||
    html.match(/channel_id=(UC[\w-]{22})/);
  if (!m) throw new Error("Não consegui descobrir o ID do canal. Preencha youtubeChannelId em data/config.json.");
  return m[1];
}

function parseFeed(xml) {
  const entries = xml.split("<entry>").slice(1);
  return entries.map((e) => {
    const get = (re) => (e.match(re) || [])[1] || "";
    return {
      videoId: get(/<yt:videoId>([^<]+)<\/yt:videoId>/),
      title: decodeXml(get(/<title>([\s\S]*?)<\/title>/)).trim(),
      published: get(/<published>([^<]+)<\/published>/),
      description: decodeXml(get(/<media:description>([\s\S]*?)<\/media:description>/)).trim(),
    };
  });
}

async function fetchFeed() {
  if (fixture) return parseFeed(fs.readFileSync(path.resolve(fixture), "utf8"));
  const id = await resolveChannelId();
  const res = await fetch(`https://www.youtube.com/feeds/videos.xml?channel_id=${id}`);
  if (!res.ok) throw new Error(`Feed do YouTube respondeu ${res.status}`);
  return parseFeed(await res.text());
}

async function fetchTranscript(videoId) {
  if (fixture) return "";
  try {
    const { YoutubeTranscript } = await import("youtube-transcript");
    for (const lang of ["pt", "pt-BR", undefined]) {
      try {
        const parts = await YoutubeTranscript.fetchTranscript(videoId, lang ? { lang } : undefined);
        const text = parts.map((p) => decodeXml(p.text)).join(" ").replace(/\s+/g, " ").trim();
        if (text.length > 200) return text;
      } catch {}
    }
  } catch {}
  return "";
}


// ---------- Newsletter (Substack) ----------
const ALLOWED = new Set(["p","h2","h3","h4","blockquote","ul","ol","li","strong","b","em","i","a","br","hr","img","figure","figcaption","pre","code"]);
const DROP_BLOCK = /<(script|style|iframe|form|button|svg|noscript)\b[\s\S]*?<\/\1>/gi;
const BAD_CLASS = /subscription-widget|button-wrapper|paywall|share-|footnote-anchor|install-substack|subscribe-widget|captioned-button/i;

function sanitizeHtml(html) {
  html = html.replace(DROP_BLOCK, "");
  const out = [];
  const stack = []; // pilha de divs: true = ignorar conteúdo
  let skip = 0;
  const re = /<(\/?)([a-zA-Z0-9]+)([^>]*)>|([^<]+)/g;
  let m;
  while ((m = re.exec(html))) {
    if (m[4] !== undefined) { if (!skip) out.push(m[4]); continue; }
    const closing = m[1] === "/";
    let tag = m[2].toLowerCase();
    const attrs = m[3] || "";
    if (tag === "div" || tag === "span" || tag === "section" || tag === "picture" || tag === "source") {
      if (tag === "div" || tag === "section") {
        if (closing) { const bad = stack.pop(); if (bad) skip--; }
        else if (!/\/\s*$/.test(attrs)) { const bad = BAD_CLASS.test(attrs); stack.push(bad); if (bad) skip++; }
      }
      continue;
    }
    if (skip) continue;
    if (tag === "h1") tag = "h2";
    if (tag === "h5" || tag === "h6") tag = "h4";
    if (!ALLOWED.has(tag)) continue;
    if (closing) { if (!["br", "hr", "img"].includes(tag)) out.push(`</${tag}>`); continue; }
    if (tag === "a") {
      const href = (attrs.match(/href="([^"]+)"/i) || [])[1] || "";
      if (!/^(https?:|mailto:)/i.test(href)) { out.push("<a>"); continue; }
      out.push(`<a href="${href}" rel="noopener">`);
    } else if (tag === "img") {
      const src = (attrs.match(/\ssrc="([^"]+)"/i) || [])[1] || "";
      const alt = (attrs.match(/\salt="([^"]*)"/i) || [])[1] || "";
      if (/^https:\/\//i.test(src)) out.push(`<img src="${src}" alt="${alt}" loading="lazy">`);
    } else out.push(`<${tag}>`);
  }
  return out.join("").replace(/<p>\s*(&nbsp;|<br>)?\s*<\/p>/g, "").replace(/<a>([\s\S]*?)<\/a>/g, "$1");
}

const plain = (html) => decodeXml(html.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();

function parseSubstack(xml) {
  return xml.split("<item>").slice(1).map((it) => {
    const get = (re) => (it.match(re) || [])[1] || "";
    const html = sanitizeHtml(decodeXml(get(/<content:encoded>([\s\S]*?)<\/content:encoded>/)));
    const link = decodeXml(get(/<link>([^<]+)<\/link>/)).trim();
    return {
      id: "substack:" + (link.split("/p/")[1] || link),
      title: decodeXml(get(/<title>([\s\S]*?)<\/title>/)).trim(),
      link,
      published: new Date(get(/<pubDate>([^<]+)<\/pubDate>/)).toISOString(),
      html,
      image: decodeXml((it.match(/<enclosure[^>]*url="([^"]+)"/) || [])[1] || ""),
    };
  });
}

const BROWSER_HEADERS = {
  "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36",
  Accept: "application/rss+xml, application/xml, application/json, text/xml;q=0.9, */*;q=0.8",
  "Accept-Language": "pt-BR,pt;q=0.9,en;q=0.8",
};

async function fetchSubstack(knownIds = new Set()) {
  const fx = fixture ? path.join(path.dirname(path.resolve(fixture)), "substack.xml") : null;
  if (fx) return fs.existsSync(fx) ? parseSubstack(fs.readFileSync(fx, "utf8")) : [];
  if (!CONFIG.substackFeed) return [];
  const base = new URL(CONFIG.substackFeed).origin;
  const erros = [];
  try {
    const res = await fetch(CONFIG.substackFeed, { headers: BROWSER_HEADERS });
    if (res.ok) return parseSubstack(await res.text());
    erros.push(`feed ${res.status}`);
  } catch (e) { erros.push("feed " + e.message); }
  try {
    const lista = await fetch(`${base}/api/v1/archive?sort=new&limit=50`, { headers: BROWSER_HEADERS });
    if (!lista.ok) throw new Error(`archive ${lista.status}`);
    const itens = await lista.json();
    const out = [];
    for (const it of itens) {
      if (it.type && it.type !== "newsletter") continue;
      if (it.audience && it.audience !== "everyone") continue;
      const id = "substack:" + it.slug;
      if (knownIds.has(id)) continue;
      const r = await fetch(`${base}/api/v1/posts/${it.slug}`, { headers: BROWSER_HEADERS });
      if (!r.ok) { erros.push(`post ${it.slug} ${r.status}`); continue; }
      const d = await r.json();
      const html = sanitizeHtml(d.body_html || "");
      if (html) out.push({ id, title: d.title || it.title, link: d.canonical_url || it.canonical_url, published: new Date(d.post_date || it.post_date).toISOString(), html });
      await new Promise((r2) => setTimeout(r2, 1500));
    }
    return out;
  } catch (e) { erros.push(e.message); }
  throw new Error("Newsletter indisponível (" + erros.join("; ") + ")");
}

function newsletterText(n) {
  const first = (n.html.match(/<p>([\s\S]*?)<\/p>/) || [])[1] || "";
  let resumo = plain(first);
  if (resumo.length > 220) resumo = resumo.slice(0, 217).replace(/\s+\S*$/, "") + "...";
  return { titulo: n.title, resumo: resumo || `Edição da newsletter Ruído Silencioso: ${n.title}.`, corpo: [], perguntas: [] };
}

// ---------- 2) Texto da página ----------
const SYSTEM_PROMPT = `Você escreve páginas de blog para o site de Hugo César, psicólogo clínico (CRP 05/79287), a partir de um vídeo dele no YouTube.

Regras de conteúdo (obrigatórias):
- Use SOMENTE o que está na transcrição e na descrição do vídeo. Não invente fatos, estudos, números ou exemplos que não estejam lá.
- Não faça diagnóstico, não prometa resultado de tratamento, não diga que a pessoa deve ou não deve fazer terapia, não use linguagem alarmista nem de captação.
- Não dê conselho clínico individual. O texto é informativo.
- Se a transcrição vier vazia, escreva só com a descrição e seja breve, sem preencher com conhecimento próprio.

Regras de voz:
- Português do Brasil, natural, claro e calmo, como o Hugo falaria. Frases diretas.
- Nunca use travessão (—) e nunca use construções de antítese do tipo "não é X, é Y".
- Sem clichês de texto de IA, sem exclamações, sem emojis.

Formato: responda APENAS com JSON válido, sem texto antes ou depois, neste formato:
{
  "titulo": "título claro da página, até 70 caracteres, que responda ou nomeie a pergunta tratada",
  "resumo": "resposta direta em 2 ou 3 frases, que faça sentido sozinha",
  "corpo": [ { "h": "subtítulo curto", "p": "parágrafo" } ],
  "perguntas": [ { "p": "pergunta que alguém faria sobre o tema", "r": "resposta curta baseada no vídeo" } ]
}
O corpo deve ter de 3 a 5 blocos e as perguntas de 3 a 4 itens.`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cleanDash = (s) => String(s).replace(/\s*[—–]\s*/g, ", ");

function normalize(json) {
  if (!json.titulo || !json.resumo || !Array.isArray(json.corpo)) throw new Error("JSON incompleto");
  return {
    titulo: cleanDash(json.titulo),
    resumo: cleanDash(json.resumo),
    corpo: json.corpo.map((b) => ({ h: b.h ? cleanDash(b.h) : "", p: cleanDash(b.p) })),
    perguntas: (json.perguntas || []).map((q) => ({ p: cleanDash(q.p), r: cleanDash(q.r) })),
  };
}

function parseJson(txt) {
  return JSON.parse(txt.slice(txt.indexOf("{"), txt.lastIndexOf("}") + 1));
}

// Gemini assiste o vídeo pelo link do YouTube (gratuito, sem precisar de transcrição)
async function writeWithGemini(post) {
  const key = process.env.GEMINI_API_KEY;
  if (!key) return null;
  const prompt = `Assista a este vídeo e escreva a página do blog sobre ele, seguindo as regras do sistema.\nTítulo do vídeo: ${post.title}\nDescrição: ${post.description.slice(0, 1500)}`;
  for (let tentativa = 1; tentativa <= 3; tentativa++) {
    try {
      const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${CONFIG.geminiModel}:generateContent`, {
        method: "POST",
        headers: { "x-goog-api-key": key, "content-type": "application/json" },
        body: JSON.stringify({
          system_instruction: { parts: [{ text: SYSTEM_PROMPT.replace("a partir de um vídeo dele no YouTube", "a partir do vídeo dele no YouTube, que você vai assistir (use a fala do vídeo como fonte)").replace("Use SOMENTE o que está na transcrição e na descrição do vídeo.", "Use SOMENTE o que é dito no vídeo e está na descrição.") }] },
          contents: [{ parts: [{ file_data: { file_uri: `https://www.youtube.com/watch?v=${post.videoId}` } }, { text: prompt }] }],
          generationConfig: { responseMimeType: "application/json", temperature: 0.4 },
        }),
      });
      if (res.status === 429 || res.status >= 500) {
        console.warn(`Gemini ${res.status} (tentativa ${tentativa}); esperando...`);
        await sleep(20000 * tentativa);
        continue;
      }
      if (!res.ok) throw new Error(`Gemini ${res.status}: ${(await res.text()).slice(0, 300)}`);
      const data = await res.json();
      const txt = (data.candidates?.[0]?.content?.parts || []).map((p) => p.text || "").join("");
      return normalize(parseJson(txt));
    } catch (err) {
      console.warn(`Gemini falhou para ${post.videoId}: ${err.message}`);
      if (tentativa === 3) return null;
      await sleep(5000);
    }
  }
  return null;
}

async function writeWithAnthropic(post) {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) return null;
  const user = `Título do vídeo: ${post.title}\n\nDescrição:\n${post.description.slice(0, 3000)}\n\nTranscrição:\n${(post.transcript || "(indisponível)").slice(0, 60000)}`;
  try {
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({ model: CONFIG.model, max_tokens: 2500, system: SYSTEM_PROMPT, messages: [{ role: "user", content: user }] }),
    });
    if (!res.ok) throw new Error(`API ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const data = await res.json();
    return normalize(parseJson(data.content.map((c) => c.text || "").join("")));
  } catch (err) {
    console.warn(`IA falhou para ${post.videoId}: ${err.message}`);
    return null;
  }
}

async function writeWithAI(post) {
  if (fixture) return null;
  return (await writeWithGemini(post)) || (await writeWithAnthropic(post));
}

function fallbackText(post) {
  const paras = post.description
    .split(/\n{2,}/)
    .map((p) => p.replace(/https?:\/\/\S+/g, "").replace(/\s+/g, " ").trim())
    .filter((p) => p.length > 40);
  const resumo = paras[0] || `Vídeo de Hugo César, psicólogo clínico, sobre: ${post.title}.`;
  return { titulo: post.title, resumo, corpo: paras.slice(1, 5).map((p) => ({ h: "", p })), perguntas: [] };
}

// Página "fina": sem transcrição nem texto suficiente. Fica fora do Google, do sitemap, do llms.txt e da lista.
function textSize(t) {
  return t.resumo.length + t.corpo.reduce((n, b) => n + b.p.length, 0) + t.perguntas.reduce((n, q) => n + q.r.length, 0);
}
const isThin = (p) => (p.html ? plain(p.html).length < 700 : !p.transcript && textSize(p.text) < 700);

// ---------- 3) Páginas ----------
const HEAD_FONTS = `<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin><link href="https://fonts.googleapis.com/css2?family=Libre+Caslon+Text:wght@400;700&family=Work+Sans:wght@400;500;600&display=swap" rel="stylesheet">`;

const header = `<header class="bl-pill"><a class="bl-h" href="/" aria-label="Voltar ao site">H</a><nav><a href="/">início</a><a href="/sobre">perfil</a><a href="/blog">blog</a><a href="/estudo">estudo</a></nav><a class="bl-ct" href="/#contato">contato</a></header>`;
const footer = `<footer class="bl-foot"><div class="bl-wrap">© ${new Date().getFullYear()} Hugo César. HC Gestão e Serviços de Psicologia e Saúde Mental · CNPJ 63.090.902/0001-86<br>Conteúdo informativo, que não substitui atendimento psicológico.</div></footer>`;

function pageShell({ title, desc, url, image, ld, body, type = "article", noindex = false }) {
  return `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(desc)}">
<link rel="canonical" href="${url}">
<meta name="robots" content="${noindex ? "noindex, follow" : "index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1"}">
<meta name="author" content="${AUTHOR.name}">
<meta property="og:type" content="${type}">
<meta property="og:locale" content="pt_BR">
<meta property="og:site_name" content="Hugo César — Psicólogo Clínico">
<meta property="og:url" content="${url}">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:image" content="${image}">
<meta name="twitter:card" content="summary_large_image">
<link rel="icon" type="image/png" href="https://www.hugocesarpsi.com.br/favicon.png">
${HEAD_FONTS}
<link rel="stylesheet" href="/blog/blog.css">
<script type="application/ld+json">${JSON.stringify(ld)}</script>
<script defer src="/_vercel/insights/script.js"></script>
</head>
<body>
${header}
<main class="bl-wrap${type === "website" ? " bl-wide" : ""}">
${body}
</main>
${footer}
</body>
</html>
`;
}



let ALL_POSTS = [];
const STOP = new Set("de da do das dos a o as os e em um uma para por com que se na no nas nos ao aos como mais menos sua seu suas seus voce vocês ser sobre entre quando porque pelo pela isso essa esse sem ou ja não nao mas ate aos".split(" "));
const toks = (str) => new Set(String(str || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter((w) => w.length > 3 && !STOP.has(w)));
function postTitle(p) { return p.text?.titulo || p.title; }
function relatedBlock(post) {
  const mine = toks(postTitle(post) + " " + (post.text?.resumo || ""));
  const scored = ALL_POSTS.filter((o) => o.slug !== post.slug && !isThin(o)).map((o) => {
    const t = toks(postTitle(o) + " " + (o.text?.resumo || ""));
    let n = 0; for (const w of mine) if (t.has(w)) n++;
    return { o, n, d: Math.abs(new Date(o.published) - new Date(post.published)) };
  }).sort((a, b) => b.n - a.n || a.d - b.d).slice(0, 3);
  if (!scored.length) return "";
  const li = scored.map(({ o }) => `<li><a href="/blog/${o.slug}">${esc(postTitle(o))}</a></li>`).join("\n");
  return `<nav class="bl-related" aria-label="Leia também"><h2>Leia também</h2>\n<ul>\n${li}\n</ul></nav>`;
}
const SOBRE_LINE = `<p class="bl-about">Quer saber mais sobre quem escreve? Veja a <a href="/sobre">formação e a forma de trabalho do psicólogo Hugo César</a> e como funciona a <a href="/#faq">psicoterapia online para adolescentes e adultos</a>.</p>`;

function renderNewsletter(post) {
  const url = `${SITE}/blog/${post.slug}`;
  const t = post.text;
  const desc = t.resumo.length > 155 ? t.resumo.slice(0, 152).replace(/\s+\S*$/, "") + "..." : t.resumo;
  const author = { "@type": "Person", "@id": AUTHOR.id, name: AUTHOR.name, url: SITE + "/" };
  const graph = [
    {
      "@type": "BlogPosting",
      "@id": url + "#post",
      headline: t.titulo,
      description: t.resumo,
      datePublished: post.published,
      dateModified: post.updated || post.published,
      inLanguage: "pt-BR",
      mainEntityOfPage: url,
      author,
      publisher: { "@id": AUTHOR.id },
      isPartOf: { "@type": "Blog", "@id": SITE + "/blog#blog", name: "Blog de Hugo César", url: SITE + "/blog" },
      sameAs: post.link,
      ...(post.image ? { image: post.image } : {}),
      articleBody: plain(post.html).slice(0, 5000),
    },
    {
      "@type": "BreadcrumbList",
      itemListElement: [
        { "@type": "ListItem", position: 1, name: "Início", item: SITE + "/" },
        { "@type": "ListItem", position: 2, name: "Blog", item: SITE + "/blog" },
        { "@type": "ListItem", position: 3, name: t.titulo, item: url },
      ],
    },
  ];
  const body = `<p class="bl-crumb"><a href="/">Início</a> / <a href="/blog">Blog</a></p>
<article>
<h1>${esc(t.titulo)}</h1>
<p class="bl-meta">Newsletter Ruído Silencioso · Por ${AUTHOR.name}, psicólogo clínico (${AUTHOR.crp}) · <time datetime="${post.published}">${dateBR(post.published)}</time></p>
${post.image ? `<figure class="bl-cover"><img src="${esc(post.image)}" alt="${esc(t.titulo)}"></figure>\n` : ""}<div class="bl-news">
${post.html}
</div>
${relatedBlock(post)}
${SOBRE_LINE}
<div class="bl-cta"><p>Receba as próximas edições da newsletter Ruído Silencioso por e-mail, ou converse comigo em psicoterapia (adolescentes 16+ e adultos, 100% online).</p><a href="https://ruidosilencioso.substack.com/" rel="noopener">Assinar a newsletter</a> <a href="https://forms.gle/FozsHnwTb6gfpxmg8" rel="noopener">Psicoterapia comigo</a></div>
<p class="bl-note">Este conteúdo é informativo e não substitui avaliação ou acompanhamento com um profissional. <a href="${post.link}" rel="noopener">Ver a edição original no Substack</a>.</p>
</article>`;
  return pageShell({ title: `${t.titulo} | Hugo César`, desc, url, image: post.image || `${SITE.replace("://", "://www.")}/og-image.jpg`, ld: { "@context": "https://schema.org", "@graph": graph }, body, noindex: isThin(post) });
}

function renderPost(post) {
  if (post.source === "substack") return renderNewsletter(post);
  const url = `${SITE}/blog/${post.slug}`;
  const thumb = `https://i.ytimg.com/vi/${post.videoId}/maxresdefault.jpg`;
  const t = post.text;
  const desc = t.resumo.length > 155 ? t.resumo.slice(0, 152).replace(/\s+\S*$/, "") + "..." : t.resumo;
  const author = { "@type": "Person", "@id": AUTHOR.id, name: AUTHOR.name, url: SITE + "/" };

  const graph = [
    {
      "@type": "BlogPosting",
      "@id": url + "#post",
      headline: t.titulo,
      description: t.resumo,
      datePublished: post.published,
      dateModified: post.updated || post.published,
      inLanguage: "pt-BR",
      mainEntityOfPage: url,
      image: thumb,
      author,
      publisher: { "@id": AUTHOR.id },
      isPartOf: { "@type": "Blog", "@id": SITE + "/blog#blog", name: "Blog de Hugo César", url: SITE + "/blog" },
      video: { "@id": url + "#video" },
    },
    {
      "@type": "VideoObject",
      "@id": url + "#video",
      name: post.title,
      description: t.resumo,
      thumbnailUrl: thumb,
      uploadDate: post.published,
      embedUrl: `https://www.youtube.com/embed/${post.videoId}`,
      contentUrl: `https://www.youtube.com/watch?v=${post.videoId}`,
      inLanguage: "pt-BR",
      author,
    },
    {
      "@type": "BreadcrumbList",
      itemListElement: [
        { "@type": "ListItem", position: 1, name: "Início", item: SITE + "/" },
        { "@type": "ListItem", position: 2, name: "Blog", item: SITE + "/blog" },
        { "@type": "ListItem", position: 3, name: t.titulo, item: url },
      ],
    },
  ];
  if (t.perguntas.length) {
    graph.push({
      "@type": "FAQPage",
      mainEntity: t.perguntas.map((q) => ({
        "@type": "Question",
        name: q.p,
        acceptedAnswer: { "@type": "Answer", text: q.r },
      })),
    });
  }

  const corpo = t.corpo.map((b) => `${b.h ? `<h2>${esc(b.h)}</h2>\n` : ""}<p>${esc(b.p)}</p>`).join("\n");
  const faq = t.perguntas.length
    ? `<h2>Perguntas frequentes</h2>\n${t.perguntas.map((q) => `<details><summary>${esc(q.p)}</summary><p>${esc(q.r)}</p></details>`).join("\n")}`
    : "";
  const transcript = post.transcript
    ? `<h2>Transcrição do vídeo</h2>\n<details><summary>Ler a transcrição completa</summary><p>${esc(post.transcript)}</p></details>`
    : "";

  const body = `<p class="bl-crumb"><a href="/">Início</a> / <a href="/blog">Blog</a></p>
<article>
<h1>${esc(t.titulo)}</h1>
<p class="bl-meta">Por ${AUTHOR.name}, psicólogo clínico (${AUTHOR.crp}) · <time datetime="${post.published}">${dateBR(post.published)}</time></p>
<p class="bl-lead">${esc(t.resumo)}</p>
<div class="bl-video" id="yt"><button type="button" aria-label="Assistir ao vídeo: ${esc(post.title)}"><img loading="lazy" src="${thumb}" alt="Capa do vídeo: ${esc(post.title)}" onerror="this.src='https://i.ytimg.com/vi/${post.videoId}/hqdefault.jpg'"><span></span></button></div>
<script>document.querySelector('#yt button').addEventListener('click',function(){var d=document.getElementById('yt');d.innerHTML='<iframe src="https://www.youtube-nocookie.com/embed/${post.videoId}?autoplay=1" title="${esc(post.title)}" allow="autoplay; encrypted-media; picture-in-picture" allowfullscreen></iframe>';});</script>
${corpo}
${faq}
${transcript}
${relatedBlock(post)}
${SOBRE_LINE}
<div class="bl-cta"><p>Quer conversar sobre isso em psicoterapia? Atendo adolescentes (16+) e adultos, 100% online.</p><a href="https://forms.gle/FozsHnwTb6gfpxmg8" rel="noopener">Psicoterapia comigo</a></div>
<p class="bl-note">Este conteúdo é informativo e não substitui avaliação ou acompanhamento com um profissional. <a href="https://www.youtube.com/watch?v=${post.videoId}" rel="noopener">Ver o vídeo original no YouTube</a>.</p>
</article>`;

  return pageShell({ title: `${t.titulo} | Hugo César`, desc, url, image: thumb, ld: { "@context": "https://schema.org", "@graph": graph }, body, noindex: isThin(post) });
}

function renderIndex(allPosts) {
  const posts = allPosts.filter((p) => !isThin(p));
  const url = `${SITE}/blog`;
  const items = posts
    .map((p) => {
      const isNews = p.source === "substack";
      const thumb = isNews && p.image
        ? `<span class="bl-th"><img loading="lazy" src="${esc(p.image)}" alt=""></span>`
        : isNews
        ? `<span class="bl-th bl-th-news"><b>ruído silencioso</b><i>newsletter</i></span>`
        : `<span class="bl-th"><img loading="lazy" src="https://i.ytimg.com/vi/${p.videoId}/mqdefault.jpg" alt=""></span>`;
      return `<li><a class="bl-row" href="/blog/${p.slug}">${thumb}<span class="bl-tx"><span class="k">${isNews ? "newsletter" : "vídeo"}</span><span class="t">${esc(p.text.titulo)}</span><span class="s">${esc(p.text.resumo)}</span><span class="m">Hugo César<em>·</em><time datetime="${p.published}">${dateBR(p.published)}</time></span></span></a></li>`;
    })
    .join("\n");
  const desc = "Textos e vídeos de Hugo César, psicólogo clínico, sobre psicoterapia, saúde mental e psicologia baseada em evidências.";
  const ld = {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "Blog",
        "@id": url + "#blog",
        name: "Blog de Hugo César",
        url,
        description: desc,
        inLanguage: "pt-BR",
        publisher: { "@id": AUTHOR.id },
        blogPost: posts.slice(0, 20).map((p) => ({ "@type": "BlogPosting", headline: p.text.titulo, url: `${SITE}/blog/${p.slug}`, datePublished: p.published })),
      },
      {
        "@type": "BreadcrumbList",
        itemListElement: [
          { "@type": "ListItem", position: 1, name: "Início", item: SITE + "/" },
          { "@type": "ListItem", position: 2, name: "Blog", item: url },
        ],
      },
    ],
  };
  const body = `<section class="bl-hero"><p class="eyebrow">blog</p>
<h1>Textos para pensar a vida com mais clareza</h1>
<p class="bl-sub">Reflexões sobre psicoterapia e saúde mental, a partir dos meus vídeos e da newsletter Ruído Silencioso. Por ${AUTHOR.name}, psicólogo clínico (${AUTHOR.crp}).</p></section>
<ul class="bl-list">
${items || "<li>Em breve, os primeiros textos.</li>"}
</ul>`;
  return pageShell({ title: "Blog | Hugo César, Psicólogo Clínico", desc, url, image: `${SITE.replace("://", "://www.")}/og-image.jpg`, ld, body, type: "website", noindex: posts.length === 0 });
}

function replaceBlock(file, start, end, content) {
  let s = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
  const block = `${start}\n${content}\n${end}`;
  if (s.includes(start) && s.includes(end)) {
    s = s.slice(0, s.indexOf(start)) + block + s.slice(s.indexOf(end) + end.length);
  } else if (file.endsWith("sitemap.xml")) {
    s = s.replace("</urlset>", `  ${block}\n</urlset>`);
  } else {
    s = s.replace(/\n## Aviso/, `\n${block}\n\n## Aviso`);
  }
  fs.writeFileSync(file, s);
}

function build(allPosts) {
  ALL_POSTS = allPosts;
  const posts = allPosts.filter((p) => !isThin(p));
  fs.mkdirSync(path.join(ROOT, "blog"), { recursive: true });
  for (const p of allPosts) {
    const dir = path.join(ROOT, "blog", p.slug);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "index.html"), renderPost(p));
  }
  fs.writeFileSync(path.join(ROOT, "blog/index.html"), renderIndex(allPosts));

  const sm =
    (posts.length ? `  <url><loc>${SITE}/blog</loc><changefreq>weekly</changefreq><priority>0.8</priority></url>\n` : "") +
    posts
      .map((p) => `  <url><loc>${SITE}/blog/${p.slug}</loc><lastmod>${(p.updated || p.published).slice(0, 10)}</lastmod><priority>0.6</priority></url>`)
      .join("\n");
  replaceBlock(path.join(ROOT, "sitemap.xml"), "<!-- blog:start -->", "<!-- blog:end -->", sm);

  const ll = `## Blog\n` + [`- [Blog de Hugo César](${SITE}/blog): textos e vídeos sobre psicoterapia e saúde mental.`, ...posts.slice(0, 30).map((p) => `- [${p.text.titulo}](${SITE}/blog/${p.slug}): ${p.text.resumo.slice(0, 140).replace(/\s+\S*$/, "")}`)].join("\n");
  replaceBlock(path.join(ROOT, "llms.txt"), "<!-- blog:start -->", "<!-- blog:end -->", ll);
}

// ---------- principal ----------
const posts = readPosts();
const known = new Set(posts.map((p) => p.videoId || p.id));
let feed = [];
try {
  feed = await fetchFeed();
} catch (err) {
  console.warn("Aviso:", err.message);
}

const novos = feed.filter((v) => v.videoId && !known.has(v.videoId)).sort((a, b) => a.published.localeCompare(b.published)).slice(-CONFIG.maxNewPerRun);
for (const v of novos) {
  console.log("Novo vídeo:", v.title);
  const post = { source: "youtube", ...v, transcript: await fetchTranscript(v.videoId) };
  post.text = (await writeWithAI(post)) || fallbackText(post);
  let slug = slugify(post.text.titulo) || post.videoId.toLowerCase();
  if (posts.some((p) => p.slug === slug)) slug = `${slug}-${post.videoId.toLowerCase()}`;
  post.slug = slug;
  posts.push(post);
}

let newsletters = [];
try {
  newsletters = await fetchSubstack(new Set(posts.filter((p) => p.id).map((p) => p.id)));
} catch (err) {
  console.warn("Aviso:", err.message);
}
// edições importadas manualmente (quando o Substack bloqueia o servidor)
const manualFile = path.join(path.dirname(POSTS_FILE), "newsletters-manual.json");
if (fs.existsSync(manualFile)) {
  const manual = JSON.parse(fs.readFileSync(manualFile, "utf8"));
  const ids = new Set(newsletters.map((n) => n.id));
  for (const m of manual) if (!ids.has(m.id)) newsletters.push(m);
}
let novasNews = 0;
for (const n of newsletters) {
  const existing = posts.find((p) => p.id === n.id);
  if (existing) {
    // mantém o texto atualizado caso a edição tenha sido corrigida no Substack
    if (n.image && existing.image !== n.image) existing.image = n.image;
    if (existing.html !== n.html && n.html) { existing.html = n.html; existing.text = newsletterText(existing); existing.updated = new Date().toISOString(); }
    continue;
  }
  console.log("Nova newsletter:", n.title);
  const post = { source: "substack", ...n };
  post.text = newsletterText(post);
  let slug = "newsletter-" + (slugify(n.title) || "edicao");
  if (posts.some((p) => p.slug === slug)) slug += "-" + n.published.slice(0, 10);
  post.slug = slug;
  posts.push(post);
  novasNews++;
}

posts.sort((a, b) => b.published.localeCompare(a.published));
writePosts(posts);
build(posts);
console.log(`Blog pronto: ${posts.length} página(s), ${novos.length} vídeo(s) e ${novasNews} newsletter(s) novos.`);
