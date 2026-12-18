// Avisa o Bing (e, por ele, o ChatGPT/Copilot) das páginas do sitemap via IndexNow.
import fs from "node:fs";
const KEY = "79f26f329059006a8694e0532cae2c5e";
const HOST = "www.hugocesarpsi.com.br";
const xml = fs.readFileSync("sitemap.xml", "utf8");
const urlList = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
const res = await fetch("https://api.indexnow.org/indexnow", {
  method: "POST",
  headers: { "Content-Type": "application/json; charset=utf-8" },
  body: JSON.stringify({ host: HOST, key: KEY, keyLocation: `https://${HOST}/${KEY}.txt`, urlList }),
});
console.log("IndexNow:", res.status, urlList.length, "URLs");
