/**
 * 图片一致性巡检：比对「COS 桶里的文件」和「数据库里引用的 key」。
 *
 * 前提：netlify/functions/cos-upload.ts 已支持 GET 列举（需要先部署）。
 *
 * 用法：
 *   node scripts/audit-images.mjs            # 只报告
 *   node scripts/audit-images.mjs --delete   # 报告并删除孤儿图
 *
 * 只巡检 dishes/ 和 ingredients/ 两个前缀 —— 它们和数据行一一对应。
 * seeds/ 是种子占位、avatars/ 属于用户资料，不在此处判定。
 */

import { readFileSync } from 'node:fs';

const env = {};
readFileSync('.env', 'utf8').split('\n').forEach((l) => {
  const m = l.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
  if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, '').trim();
});

const SUPABASE_URL = env.VITE_SUPABASE_URL + '/rest/v1';
const KEY = env.VITE_SUPABASE_ANON_KEY;
const FUNC_URL = env.VITE_UPLOAD_FUNCTION_URL || '/.netlify/functions/cos-upload';
const TOKEN = env.VITE_UPLOAD_TOKEN;
const H = { apikey: KEY, 'Content-Type': 'application/json' };

const DELETE_ORPHANS = process.argv.includes('--delete');

async function fetchRows(table, fields) {
  const res = await fetch(`${SUPABASE_URL}/${table}?select=${fields}`, { headers: H });
  if (!res.ok) throw new Error(`拉取 ${table} 失败：HTTP ${res.status}`);
  return res.json();
}

async function listBucket(prefix) {
  const res = await fetch(FUNC_URL, {
    method: 'GET',
    headers: { 'x-prefix': prefix, 'x-upload-token': TOKEN },
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`列举 ${prefix} 失败：HTTP ${res.status} ${text.slice(0, 200)}`);
  return JSON.parse(text).keys;
}

async function deleteObject(key) {
  const res = await fetch(FUNC_URL, {
    method: 'DELETE',
    headers: { 'x-object-key': key, 'x-upload-token': TOKEN },
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`删除 ${key} 失败：HTTP ${res.status} ${text.slice(0, 160)}`);
  }
}

const TARGETS = [
  { table: 'dishes', folder: 'dishes/', field: 'cover_image', label: '菜品' },
  { table: 'ingredients', folder: 'ingredients/', field: 'image', label: '食材' },
];

let orphanTotal = 0;
let missingTotal = 0;

for (const t of TARGETS) {
  const rows = await fetchRows(t.table, `id,name,${t.field}`);
  const referenced = new Map();
  for (const r of rows) {
    const v = (r[t.field] || '').trim().replace(/^\/+/, '');
    if (v.startsWith(t.folder)) referenced.set(v, r.name);
  }

  const bucketKeys = await listBucket(t.folder);
  const bucketSet = new Set(bucketKeys);

  const orphans = bucketKeys.filter((k) => !referenced.has(k));
  const missing = [...referenced.keys()].filter((k) => !bucketSet.has(k));

  console.log(`\n=== ${t.label}（${t.folder}）===`);
  console.log(`数据库引用 ${referenced.size} 个 key，桶里 ${bucketKeys.length} 个文件`);

  if (missing.length) {
    missingTotal += missing.length;
    console.log(`\n⚠️  数据引用了但桶里没有（会显示不出图）：`);
    missing.forEach((k) => console.log(`   ${referenced.get(k)} → ${k}`));
  }

  if (orphans.length) {
    orphanTotal += orphans.length;
    console.log(`\n🗑  桶里有但没有任何数据引用（孤儿）：`);
    orphans.forEach((k) => console.log(`   ${k}`));
    if (DELETE_ORPHANS) {
      for (const k of orphans) {
        try {
          await deleteObject(k);
          console.log(`   已删除 ${k}`);
        } catch (e) {
          console.error(`   ${e.message}`);
        }
      }
    }
  }

  if (!orphans.length && !missing.length) console.log('✅ 完全一致');
}

console.log(`\n=== 汇总 ===`);
console.log(`孤儿图：${orphanTotal} 张${orphanTotal && !DELETE_ORPHANS ? '（加 --delete 清理）' : ''}`);
console.log(`失效引用：${missingTotal} 个`);
process.exitCode = missingTotal > 0 ? 1 : 0;
