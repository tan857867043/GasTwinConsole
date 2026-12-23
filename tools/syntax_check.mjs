import fs from 'fs';

const file = process.argv[2] || '管道程序化建模工具.html';
const src = fs.readFileSync(file, 'utf8');
const re = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
let m, n = 0, bad = 0;
while ((m = re.exec(src))) {
  const attrs = m[1] || '';
  if (/\bsrc\s*=/.test(attrs)) continue;
  n++;
  const code = m[2];
  try {
    new Function(code);
  } catch (e) {
    bad++;
    const before = src.slice(0, m.index);
    const line = before.split('\n').length;
    console.log(`[FAIL] script #${n} 起始行 ${line}: ${e.message}`);
  }
}
console.log(`scripts=${n} failed=${bad}`);
process.exit(bad ? 1 : 0);
