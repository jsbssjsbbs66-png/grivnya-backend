/** Під час складання на сервері: стиснуті копії, щоб друг завантажував менше. */
import fs from "node:fs";
import path from "node:path";
import { gzipSync } from "node:zlib";
const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
for (const f of walk("game")) {
  if (!/\.(js|css|json|bin|svg)$/.test(f)) continue;
  const a = fs.readFileSync(f);
  const b = gzipSync(a, { level: 9 });
  if (b.length < a.length * 0.9) fs.writeFileSync(`${f}.gz`, b);
}
