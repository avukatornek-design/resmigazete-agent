/**
 * Resmî Gazete aktif link denetleyici (proxy'siz, hızlı) – v2.5
 * - PDF/HTML için önce HEAD, sonra Range: bytes=0-0 ile hafif GET
 * - Redirect’leri otomatik takip (fetch default)
 * - Başarılı sayılan status: 200, 206, 301, 302, 303, 304
 * - 10 paralel istek, 4 sn timeout
 * - Çıktılar: alive_links.txt ve results.json
 */

const fs = require("fs");

// ====== Ayarlar ======
const TIMEOUT_MS = 4000;
const CONCURRENCY = 10;
const MAX_INDEX = 15; // RG’de genelde 1..10 HTML, 1..15 PDF. Gerekirse azalt.
const SUCCESS = new Set([200, 206, 301, 302, 303, 304]);

// Tarayıcı benzeri header’lar
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0 Safari/537.36";

function acceptFor(url) {
  return url.endsWith(".pdf")
    ? "application/pdf,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8"
    : "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8";
}

// Timeout’lu fetch
async function fetchWithTimeout(url, options = {}, timeoutMs = TIMEOUT_MS) {
  const ctrl = new AbortController();
  const id = setTimeout(() => ctrl.abort(new Error("TIMEOUT")), timeoutMs);
  try {
    const res = await fetch(url, { ...options, signal: ctrl.signal });
    return res;
  } finally {
    clearTimeout(id);
  }
}

// HEAD denemesi (redirect follow = default)
async function tryHEAD(url) {
  try {
    const res = await fetchWithTimeout(url, {
      method: "HEAD",
      headers: {
        "User-Agent": UA,
        Accept: acceptFor(url),
        Referer: "https://www.resmigazete.gov.tr/",
        "Accept-Encoding": "identity",
        Connection: "keep-alive",
      },
    });
    return { status: res.status, error: "" };
  } catch (e) {
    return { status: 0, error: e.name || e.message || String(e) };
  }
}

// Çok hafif GET (Range 0-0) → PDF varsa genelde 206 döner
async function tryRANGE(url) {
  try {
    const res = await fetchWithTimeout(url, {
      method: "GET",
      headers: {
        "User-Agent": UA,
        Accept: acceptFor(url),
        Range: "bytes=0-0",
        Referer: "https://www.resmigazete.gov.tr/",
        "Accept-Encoding": "identity",
        Connection: "keep-alive",
      },
    });
    try {
      await res.body?.cancel?.();
    } catch {}
    return { status: res.status, error: "" };
  } catch (e) {
    return { status: 0, error: e.name || e.message || String(e) };
  }
}

async function checkOne(url) {
  let head = await tryHEAD(url);
  if (SUCCESS.has(head.status))
    return { url, status: head.status, via: "HEAD", err: "" };

  let rng = await tryRANGE(url);
  if (SUCCESS.has(rng.status))
    return { url, status: rng.status, via: "RANGE", err: "" };

  try {
    const res = await fetchWithTimeout(url, {
      method: "GET",
      headers: {
        "User-Agent": UA,
        Accept: acceptFor(url),
        Referer: "https://www.resmigazete.gov.tr/",
        "Accept-Encoding": "identity",
        Connection: "keep-alive",
      },
    });
    await res.body?.cancel?.();
    if (SUCCESS.has(res.status)) {
      return { url, status: res.status, via: "GET", err: "" };
    }
    return { url, status: res.status, via: "GET", err: "" };
  } catch (e) {
    return { url, status: 0, via: "GET", err: e.name || e.message || String(e) };
  }
}

// Basit paralel havuz
async function runPool(items, worker, concurrency = CONCURRENCY) {
  const out = [];
  const it = items[Symbol.iterator]();
  const workers = Array.from({ length: concurrency }, async function loop() {
    for (;;) {
      const n = it.next();
      if (n.done) return;
      const r = await worker(n.value);
      out.push(r);
    }
  });
  await Promise.all(workers);
  return out;
}

// URL’leri üret
function buildUrls(date = new Date()) {
  const yyyy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, "0");
  const dd = String(date.getDate()).padStart(2, "0");
  const tag = `${yyyy}${mm}${dd}`;
  const base = `https://www.resmigazete.gov.tr/eskiler/${yyyy}/${mm}/${tag}`;

  const list = [];
  for (let i = 1; i <= MAX_INDEX; i++) {
    list.push(`${base}-${i}.htm`);
    list.push(`${base}-${i}.pdf`);
  }
  return list;
}

(async function main() {
  const today = new Date();
  const urls = buildUrls(today);

  console.log(`\n🔎 ${urls.length} URL kontrol ediliyor (${today.toISOString().slice(0, 10)})...`);

  const results = await runPool(urls, checkOne, CONCURRENCY);

  // Dosyalar
  const alive = results.filter((r) => SUCCESS.has(r.status));
  fs.writeFileSync("alive_links.txt", alive.map((r) => r.url).join("\n"));
  fs.writeFileSync("results.json", JSON.stringify(results, null, 2));

  // Konsol tablosu
  const rows = [
    ["#", "url", "status", "via", "err"],
    ...results.map((r, i) => [i, r.url, r.status, r.via, r.err || ""]),
  ];
  const widths = [4, 70, 6, 6, 40];
  const fmt = (s, w) =>
    (s + "").length > w ? (s + "").slice(0, w - 1) + "…" : (s + "").padEnd(w);
  console.log("\n" + rows.map((row) => row.map((c, i) => fmt(c, widths[i])).join(" | ")).join("\n"));

  console.log(
    `\n🟢 CANLI: ${alive.length}  |  ⚠️ 404: ${results.filter((r) => r.status === 404).length}  |  ❌ Diğer: ${
      results.filter((r) => !SUCCESS.has(r.status) && r.status !== 404).length
    }\n`
  );
})();

