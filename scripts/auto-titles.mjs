import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// ===== 核心配置（按需调整）=====
const LOW_WATERMARK = 15;            // 待发布少于 15 条时触发补货
const TARGET_ADD_COUNT = 5;          // 每次目标补充 5 条
const CANDIDATE_COUNT = 12;          // 每轮让 Gemini 生成候选数
const MAX_GENERATION_ROUNDS = 2;     // 最多补跑几轮
const ENABLE_SEMANTIC_REVIEW = true; // 开启二次语义查重复核
const AUTO_GIT_SYNC = true;          // 正式运行时自动 pull / commit / push
const GEMINI_CLIENT_URL = 'file:///D:/gemini-auto-polish/gemini-web-client.mjs';
// ===============================

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

const POSTS_DIR = path.join(ROOT_DIR, 'src', 'content', 'posts');
const TITLES_FILE = path.join(ROOT_DIR, 'scripts', 'titles.json');
const TITLES_BACKUP_FILE = path.join(ROOT_DIR, 'scripts', 'titles.bak.json');
const TAGS_POOL_FILE = path.join(ROOT_DIR, 'scripts', 'tags-pool.json');
const EXISTING_TITLES_FILE = path.join(ROOT_DIR, 'scripts', 'existing-titles.json');
const DEFAULT_PROMPT_FILE = path.join(ROOT_DIR, 'scripts', 'default-prompt.md');
const DIRECTIONS_FILE = path.join(ROOT_DIR, 'scripts', 'directions.json');
const PREVIEW_FILE = path.join(ROOT_DIR, 'scripts', 'titles-preview.json');

const FORCE_RUN = process.argv.includes('--force');
const DRY_RUN = process.argv.includes('--dry-run');

const DEFAULT_TAGS_POOL = [
  'ambient-bamboo', 'bamboo-decking', 'bamboo-flooring', 'bamboo-panels',
  'bamboo-plywood', 'bamboo-veneer', 'bamboo-vs-vinyl', 'buyer-guide',
  'cabinet-making', 'cali-floors-bamboo', 'cnc-machining', 'dasso-bamboo',
  'edge-banding', 'floor-maintenance', 'floor-restoration', 'flooring-cost',
  'formaldehyde-emissions', 'hardwood-alternative', 'home-depot-bamboo',
  'humidity-control', 'indoor-air-quality', 'machining-parameters',
  'plyboo-bamboo', 'quality-control', 'strand-woven-bamboo',
  'sustainable-flooring', 'waterproof-flooring', 'woodpecker-bamboo',
];

// 相似度计算时剔除的高频通用词（保留国家、品牌、工艺、空间与问题词）
const STOP_WORDS = new Set([
  'the', 'a', 'an', 'and', 'or', 'for', 'of', 'to', 'in', 'on', 'with', 'from',
  'vs', 'by', 'at', 'as', 'is', 'are', 'be', 'can', 'you', 'your', 'that', 'how',
  'what', 'why', 'when', 'which', 'does', 'bamboo', 'flooring', 'floor', 'floors',
  'guide', 'guides', 'complete', 'buying', 'buyer', 'buyers', 'tips', 'faq', 'faqs',
  'checklist', 'explained', 'market', 'trends', 'trend', 'style', 'styles', 'rules',
  'limits', 'safe', 'specs', 'spec', 'answers', 'routine', 'clean', 'real', 'common',
  'practical', 'find', 'reliable', 'global', 'b2b', 'channel', 'channels',
  'before', 'first', 'each', 'room', 'type', 'types', 'space', 'cost', 'costs',
  'review', 'reviews', 'vs',
]);

// 常见竹地板品牌与海外零售渠道库（自动检测已覆盖项）
const KNOWN_BRANDS = [
  'Dasso', 'Plyboo', 'Cali Floors', 'Cali Bamboo', 'Woodpecker', 'Ambient',
  'Teragren', 'Mannington', 'Shaw', 'Home Depot', 'Lowes', 'Lowe\'s', 'Costco',
  'IKEA', 'BuildDirect', 'Lumber Liquidators', 'LL Flooring', 'Bamboo Hardwoods',
  'Moso', 'Smith & Fong', 'Morning Star', 'EcoTimber',
];

const BANNED_TITLE_REGEX = /\b(ultimate|best|top\s+\d+|#1|no\.?\s*1|100%|guaranteed?|game[- ]changer|unlock|delve|tapestry|seamless|cutting[- ]edge|elevate|transform)\b/i;

function stripBom(str) {
  return String(str || '').replace(/^\uFEFF/, '');
}

function sanitizeSlug(rawText) {
  return String(rawText || '')
    .toLowerCase()
    .trim()
    .replace(/\.md$/i, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
}

function getBeijingTimestamp() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    hour12: false,
  }).formatToParts(new Date());
  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  const hour = map.hour === '24' ? '00' : map.hour;
  return `${map.year}-${map.month}-${map.day} ${hour}:${map.minute}:${map.second}`;
}

function isTaskPending(item) {
  if (!item) return false;
  if (item.published === true) return false;
  if (item.published === false) return true;
  return !item.title || !item.title.trim() || !item.slug || !item.slug.trim();
}

function unquoteYaml(raw) {
  const s = raw.trim();
  if (s.startsWith('"') && s.endsWith('"')) {
    try {
      return JSON.parse(s);
    } catch {
      return s.slice(1, -1).replace(/\\"/g, '"').trim();
    }
  }
  if (s.startsWith("'") && s.endsWith("'")) {
    return s.slice(1, -1).replace(/''/g, "'").trim();
  }
  return s;
}

function extractTitleFromMarkdown(content) {
  const clean = stripBom(content);
  const fmMatch = clean.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (fmMatch) {
    const titleLine = fmMatch[1].match(/^title:\s*(.+)$/m);
    if (titleLine) return unquoteYaml(titleLine[1]);
  }
  const h1Match = clean.match(/^#\s+(.+)$/m);
  return h1Match ? h1Match[1].trim() : '';
}

function extractTagsFromMarkdown(content) {
  const clean = stripBom(content);
  const fmMatch = clean.match(/^---\s*\r?\n([\s\S]*?)\r?\n---/);
  if (!fmMatch) return [];
  const fm = fmMatch[1];
  const tags = [];

  const inlineMatch = fm.match(/^tags:\s*\[([^\]]*)\]/m);
  if (inlineMatch) {
    inlineMatch[1]
      .split(',')
      .map((t) => sanitizeSlug(t.replace(/['"]/g, '')))
      .filter(Boolean)
      .forEach((t) => tags.push(t));
  }
  const blockMatch = fm.match(/^tags:\s*\r?\n((?:\s*-\s*.+\r?\n?)+)/m);
  if (blockMatch) {
    blockMatch[1]
      .split(/\r?\n/)
      .map((line) => sanitizeSlug(line.replace(/^\s*-\s*/, '').replace(/['"]/g, '')))
      .filter(Boolean)
      .forEach((t) => tags.push(t));
  }
  return tags;
}

function normalizeText(str) {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function simpleStem(word) {
  if (word.length >= 5 && word.endsWith('ies')) {
    return `${word.slice(0, -3)}y`;
  }
  if (word.length >= 4 && word.endsWith('s') && !/(ss|us|is|as|os)$/.test(word)) {
    return word.slice(0, -1);
  }
  return word;
}

function tokenize(str) {
  const norm = normalizeText(str);
  if (!norm) return new Set();
  const tokens = new Set();
  for (const raw of norm.split(/\s+/)) {
    if (raw.length < 2 || STOP_WORDS.has(raw)) continue;
    const stemmed = simpleStem(raw);
    if (stemmed.length >= 2 && !STOP_WORDS.has(stemmed)) {
      tokens.add(stemmed);
    }
  }
  return tokens;
}

function calcSimilarity(tokensA, tokensB) {
  if (tokensA.size === 0 || tokensB.size === 0) {
    return { shared: 0, jaccard: 0, overlap: 0 };
  }
  let shared = 0;
  for (const t of tokensA) {
    if (tokensB.has(t)) shared++;
  }
  const union = tokensA.size + tokensB.size - shared;
  const jaccard = union > 0 ? shared / union : 0;
  const overlap = shared / Math.min(tokensA.size, tokensB.size);
  return { shared, jaccard, overlap };
}

function scanExistingTitlesAndTags(titlesList) {
  const tagSet = new Set(DEFAULT_TAGS_POOL.map((t) => sanitizeSlug(t)).filter(Boolean));
  if (fs.existsSync(TAGS_POOL_FILE)) {
    try {
      const pool = JSON.parse(stripBom(fs.readFileSync(TAGS_POOL_FILE, 'utf8')));
      if (Array.isArray(pool)) {
        pool.map((t) => sanitizeSlug(t)).filter(Boolean).forEach((t) => tagSet.add(t));
      }
    } catch (err) {
      console.warn(`[警告] 读取 tags-pool.json 失败: ${err.message}`);
    }
  }

  const byKey = new Map();
  if (fs.existsSync(POSTS_DIR)) {
    const files = fs.readdirSync(POSTS_DIR).filter((f) => /\.(md|mdx)$/i.test(f));
    for (const file of files) {
      const slug = file.replace(/\.(md|mdx)$/i, '');
      const raw = fs.readFileSync(path.join(POSTS_DIR, file), 'utf8');
      const title = extractTitleFromMarkdown(raw);
      const fileTags = extractTagsFromMarkdown(raw);
      fileTags.forEach((t) => tagSet.add(t));

      if (title) {
        byKey.set(slug, { slug, finalTitle: title, plannedTitle: '', tags: fileTags, published: true });
      }
    }
  }

  let pendingCount = 0;
  titlesList.forEach((row, idx) => {
    const pending = isTaskPending(row);
    if (pending) pendingCount++;

    const rowSlug = String(row.slug || '').trim();
    const rowTitle = String(row.title || row.topicHint || row.topic || '').trim();
    const existing = rowSlug ? byKey.get(rowSlug) : null;

    if (existing) {
      if (rowTitle && rowTitle !== existing.finalTitle) existing.plannedTitle = rowTitle;
      existing.published = !pending;
    } else {
      const key = rowSlug || `pending-${idx + 1}`;
      byKey.set(key, {
        slug: rowSlug,
        finalTitle: rowTitle,
        plannedTitle: '',
        tags: [],
        published: !pending,
      });
    }
  });

  const dedupSet = new Set();
  for (const entry of byKey.values()) {
    if (entry.finalTitle) dedupSet.add(entry.finalTitle);
    if (entry.plannedTitle) dedupSet.add(entry.plannedTitle);
  }

  return {
    entries: Array.from(byKey.values()),
    dedupTitles: Array.from(dedupSet),
    tagsPool: Array.from(tagSet).sort(),
    pendingCount,
  };
}

function saveExistingSnapshot(scanResult) {
  const output = {
    updatedAt: new Date().toISOString(),
    stats: {
      totalRecords: scanResult.entries.length,
      uniqueTitlesForDedup: scanResult.dedupTitles.length,
      uniqueTagsInPool: scanResult.tagsPool.length,
      unpublishedInQueue: scanResult.pendingCount,
      lowWatermark: LOW_WATERMARK,
      needReplenish: scanResult.pendingCount < LOW_WATERMARK,
    },
    tagsPool: scanResult.tagsPool,
    entries: scanResult.entries,
    dedupTitles: scanResult.dedupTitles,
  };
  writeJsonAtomic(EXISTING_TITLES_FILE, output);
}

function detectCoveredBrands(dedupTitles) {
  const normalizedAll = dedupTitles.map((t) => normalizeText(t));
  const covered = [];
  for (const brand of KNOWN_BRANDS) {
    const bNorm = normalizeText(brand);
    if (!bNorm) continue;
    const pattern = new RegExp(`\\b${bNorm.replace(/\s+/g, '\\s+')}\\b`);
    if (normalizedAll.some((t) => pattern.test(t))) {
      covered.push(brand);
    }
  }
  return Array.from(new Set(covered));
}

function loadDirections() {
  if (!fs.existsSync(DIRECTIONS_FILE)) return [];
  try {
    const data = JSON.parse(stripBom(fs.readFileSync(DIRECTIONS_FILE, 'utf8')));
    return Array.isArray(data) ? data : [];
  } catch (err) {
    console.warn(`[警告] 读取 directions.json 失败，将走默认兜底提示词: ${err.message}`);
    return [];
  }
}

function buildGenerationPrompt({ template, dedupTitles, tagsPool, coveredBrands, activeDirection, candidateCount, targetCount }) {
  const extraDirection = activeDirection
    ? `请优先围绕以下新选题方向规划（如该方向不足以撑起全部候选，可少量结合 A–F 分类拉开差异）：\n- 方向内容：${activeDirection.direction}\n- 目标市场：${activeDirection.targetMarket || 'Global'}`
    : '本次无额外指定方向，请严格按照下方 A–F 分类交错均衡规划差异化新选题，并优先拓展未被现有队列覆盖的国家/地区与长尾痛点。';

  return template
    .replaceAll('{{CANDIDATE_COUNT}}', String(candidateCount))
    .replaceAll('{{TARGET_COUNT}}', String(targetCount))
    .replaceAll('{{EXTRA_DIRECTION}}', extraDirection)
    .replaceAll('{{COVERED_BRANDS}}', coveredBrands.length > 0 ? coveredBrands.join(', ') : '暂无')
    .replaceAll('{{TAGS_POOL}}', tagsPool.join(', '))
    .replaceAll('{{EXISTING_TITLES}}', dedupTitles.join('\n'));
}

function extractJsonArray(rawText) {
  let cleaned = String(rawText || '')
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  const firstBracket = cleaned.indexOf('[');
  const lastBracket = cleaned.lastIndexOf(']');
  if (firstBracket !== -1 && lastBracket > firstBracket) {
    const parsed = JSON.parse(cleaned.slice(firstBracket, lastBracket + 1));
    if (Array.isArray(parsed)) return parsed;
  }

  const firstBrace = cleaned.indexOf('{');
  const lastBrace = cleaned.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    const obj = JSON.parse(cleaned.slice(firstBrace, lastBrace + 1));
    const arrVal = Object.values(obj).find((v) => Array.isArray(v));
    if (arrVal) return arrVal;
  }

  throw new Error('未在模型回复中找到合法 JSON 数组');
}

function extractJsonObject(rawText) {
  let cleaned = String(rawText || '')
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  const firstBrace = cleaned.indexOf('{');
  const lastBrace = cleaned.lastIndexOf('}');
  if (firstBrace === -1 || lastBrace <= firstBrace) {
    throw new Error('未在模型回复中找到合法 JSON 对象');
  }
  return JSON.parse(cleaned.slice(firstBrace, lastBrace + 1));
}

function normalizeCandidateTags(item, tagsPoolSet) {
  const rawTags = Array.isArray(item?.tags) ? item.tags : [];
  const rawNew = Array.isArray(item?.newTags) ? item.newTags : [];
  const allClean = Array.from(
    new Set(['bamboo-flooring', ...rawTags, ...rawNew].map((t) => sanitizeSlug(t)).filter(Boolean))
  ).slice(0, 5);

  const reusedTags = allClean.filter((t) => tagsPoolSet.has(t));
  const newTags = allClean.filter((t) => !tagsPoolSet.has(t));
  return { tags: allClean, reusedTags, newTags };
}

function filterByHardRules(candidates, referenceTitles, tagsPoolSet) {
  const refNorms = new Set(referenceTitles.map((t) => normalizeText(t)));
  const refTokenList = referenceTitles.map((t) => ({ title: t, tokens: tokenize(t) }));
  const accepted = [];
  const rejected = [];

  for (const item of candidates) {
    const title = String(item?.title || '').replace(/\s+/g, ' ').trim();
    if (!title) {
      rejected.push({ title: '(空)', reason: '标题为空' });
      continue;
    }
    if (title.length < 38 || title.length > 82) {
      rejected.push({ title, reason: `长度越界（${title.length} 字符，要求 38–82）` });
      continue;
    }
    if (title.includes('~')) {
      rejected.push({ title, reason: '包含半角波浪号 ~' });
      continue;
    }
    if (/\[\d+(?:,\s*\d+)*\]/.test(title)) {
      rejected.push({ title, reason: '包含引用编号' });
      continue;
    }
    if (BANNED_TITLE_REGEX.test(title)) {
      rejected.push({ title, reason: '包含禁用夸大词' });
      continue;
    }

    const norm = normalizeText(title);
    if (refNorms.has(norm)) {
      rejected.push({ title, reason: '与现有标题精确重复' });
      continue;
    }

    const candTokens = tokenize(title);
    let hitTitle = '';
    let hitReason = '';
    for (const ref of refTokenList) {
      const sim = calcSimilarity(candTokens, ref.tokens);
      const minSize = Math.min(candTokens.size, ref.tokens.size);
      if (sim.jaccard >= 0.55 || (minSize >= 3 && sim.overlap >= 0.75)) {
        hitTitle = ref.title;
        hitReason = `词面重合过高 (Jaccard=${sim.jaccard.toFixed(2)}, Overlap=${sim.overlap.toFixed(2)})`;
        break;
      }
    }
    if (hitTitle) {
      rejected.push({ title, reason: `${hitReason} -> "${hitTitle}"` });
      continue;
    }

    const tagInfo = normalizeCandidateTags(item, tagsPoolSet);
    refNorms.add(norm);
    refTokenList.push({ title, tokens: candTokens });
    accepted.push({ ...item, title, ...tagInfo });
  }

  return { accepted, rejected };
}

function findTopSimilarTitles(targetTitle, poolTitles, topK = 5) {
  const targetTokens = tokenize(targetTitle);
  return poolTitles
    .map((t) => {
      const sim = calcSimilarity(targetTokens, tokenize(t));
      return { title: t, score: sim.overlap * 0.6 + sim.jaccard * 0.4 };
    })
    .filter((x) => x.score > 0.12)
    .sort((a, b) => b.score - a.score)
    .slice(0, topK)
    .map((x) => x.title);
}

async function runSemanticReview(candidates, referenceTitles, requestGeminiWeb) {
  if (!ENABLE_SEMANTIC_REVIEW || candidates.length === 0) return candidates;

  const payload = candidates.map((c, idx) => ({
    index: idx,
    candidate: c.title,
    category: c.category || '',
    similarExisting: findTopSimilarTitles(c.title, referenceTitles, 5),
  }));

  const reviewPrompt = `
你是 www.allbambooflooring.com 的资深英文 SEO 主编。请逐条审核以下候选标题是否与各自对应的 similarExisting（现有文章与排队标题）以及本批其他候选标题存在“搜索意图高度重叠 / 换皮重复 / 实质写同一国家或同一问题”的问题。

判断标准：
- 如果同属竹地板大类，但国家市场不同、或切入的工程参数/施工痛点/延伸竹制品/标签聚合主题明显不同，判 keep: true。
- 如果是把核心词换了顺序或换了同义词，实质仍讲同一篇文章（或重复评测已覆盖品牌），判 keep: false。
- 如果候选之间互相撞题，只保留更好的一条，其余判 keep: false。

待审核清单：
${JSON.stringify(payload, null, 2)}

只输出纯 JSON 对象，不要附加任何解释或表格：
{
  "results": [
    { "index": 0, "keep": true, "reason": "简短中文理由" }
  ]
}
`.trim();

  try {
    console.log(`[语义复核] 正在对 ${candidates.length} 条通过硬筛选的候选做重复度复核...`);
    const raw = await requestGeminiWeb(reviewPrompt, '"results"', ROOT_DIR);
    const parsed = extractJsonObject(raw);
    const resultMap = new Map();
    if (Array.isArray(parsed.results)) {
      for (const r of parsed.results) {
        if (typeof r.index === 'number') resultMap.set(r.index, r);
      }
    }

    const kept = [];
    candidates.forEach((c, idx) => {
      const verdict = resultMap.get(idx);
      if (verdict && verdict.keep === false) {
        console.log(`  [语义剔除] ${c.title} | 理由: ${verdict.reason || '意图重复'}`);
      } else {
        kept.push({ ...c, reviewReason: verdict?.reason || '通过复核' });
      }
    });
    return kept;
  } catch (err) {
    console.warn(`[警告] 语义复核调用或解析失败，回退保留硬筛选结果: ${err.message}`);
    return candidates;
  }
}

function writeJsonAtomic(filePath, dataObj) {
  const jsonStr = `${JSON.stringify(dataObj, null, 2)}\n`;
  JSON.parse(jsonStr);
  const tmpPath = `${filePath}.tmp`;
  fs.writeFileSync(tmpPath, jsonStr, 'utf8');
  fs.renameSync(tmpPath, filePath);
}

const GIT_ENV = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_EDITOR: 'true' };

function gitPullSafe() {
  if (!AUTO_GIT_SYNC || DRY_RUN) return;
  try {
    console.log('[Git] 拉取仓库最新状态...');
    execSync('git pull --rebase --autostash', { cwd: ROOT_DIR, stdio: 'inherit', timeout: 60000, env: GIT_ENV });
  } catch (err) {
    console.warn(`[Git] pull 失败（继续使用本地文件执行）: ${err.message}`);
  }
}

function gitCommitAndPush(files, addedCount) {
  if (!AUTO_GIT_SYNC || DRY_RUN) return;
  try {
    const existingFiles = files.filter((f) => fs.existsSync(f)).map((f) => path.relative(ROOT_DIR, f));
    if (existingFiles.length === 0) return;

    const addArgs = existingFiles.map((f) => `"${f}"`).join(' ');
    execSync(`git add -- ${addArgs}`, { cwd: ROOT_DIR, stdio: 'inherit', env: GIT_ENV });

    const staged = execSync('git diff --cached --name-only', { cwd: ROOT_DIR, encoding: 'utf8', env: GIT_ENV }).trim();
    if (!staged) {
      console.log('[Git] 无变更需要提交。');
      return;
    }

    execSync(`git commit -m "chore(titles): auto append ${addedCount} planned titles"`, {
      cwd: ROOT_DIR,
      stdio: 'inherit',
      env: GIT_ENV,
    });
    execSync('git pull --rebase --autostash', { cwd: ROOT_DIR, stdio: 'inherit', timeout: 60000, env: GIT_ENV });
    execSync('git push', { cwd: ROOT_DIR, stdio: 'inherit', timeout: 60000, env: GIT_ENV });
    console.log('[Git] 推送成功！');
  } catch (err) {
    console.error(`[Git] 自动提交/推送失败，可稍后手动处理: ${err.message}`);
  }
}

async function main() {
  console.log(`=== 自动补标题任务启动 [allbambooflooring.com] (${getBeijingTimestamp()}) ===`);
  console.log(`模式: ${DRY_RUN ? '试运行(DRY_RUN，不修改 titles.json)' : '正式写入'} | 强制补货: ${FORCE_RUN ? '是' : '否'}`);

  gitPullSafe();

  if (!fs.existsSync(TITLES_FILE)) {
    throw new Error(`未找到 titles.json: ${TITLES_FILE}`);
  }
  if (!fs.existsSync(DEFAULT_PROMPT_FILE)) {
    throw new Error(`未找到 default-prompt.md: ${DEFAULT_PROMPT_FILE}`);
  }

  const titlesList = JSON.parse(stripBom(fs.readFileSync(TITLES_FILE, 'utf8')));
  const initialScan = scanExistingTitlesAndTags(titlesList);
  const tagsPoolSet = new Set(initialScan.tagsPool);

  console.log(`历史+待发去重标题池: ${initialScan.dedupTitles.length} 条 | 现有标签池: ${initialScan.tagsPool.length} 个 | 当前待发布: ${initialScan.pendingCount} 条 | 补货阈值: < ${LOW_WATERMARK}`);

  if (!FORCE_RUN && initialScan.pendingCount >= LOW_WATERMARK) {
    console.log(`当前库存充足（${initialScan.pendingCount} >= ${LOW_WATERMARK}），无需调用 Gemini，正常退出。`);
    if (!DRY_RUN) saveExistingSnapshot(initialScan);
    return;
  }

  const { requestGeminiWeb } = await import(GEMINI_CLIENT_URL);
  const template = stripBom(fs.readFileSync(DEFAULT_PROMPT_FILE, 'utf8'));
  const directions = loadDirections();
  const activeDirectionIdx = directions.findIndex((d) => d && d.status === 'pending' && d.direction);
  const activeDirection = activeDirectionIdx !== -1 ? directions[activeDirectionIdx] : null;
  const coveredBrands = detectCoveredBrands(initialScan.dedupTitles);

  console.log(`选题来源: ${activeDirection ? `新方向池 [${activeDirection.id || '未编号'}]` : 'default-prompt.md 默认兜底'}`);
  if (coveredBrands.length > 0) console.log(`已自动识别覆盖品牌/渠道: ${coveredBrands.join(', ')}`);

  const selected = [];
  let rollingReferenceTitles = [...initialScan.dedupTitles];

  for (let round = 1; round <= MAX_GENERATION_ROUNDS && selected.length < TARGET_ADD_COUNT; round++) {
    const need = TARGET_ADD_COUNT - selected.length;
    const askCount = Math.max(CANDIDATE_COUNT, need * 2);
    console.log(`\n[生成第 ${round}/${MAX_GENERATION_ROUNDS} 轮] 目标还差 ${need} 条，向 Gemini 请求 ${askCount} 条候选...`);

    const prompt = buildGenerationPrompt({
      template,
      dedupTitles: rollingReferenceTitles,
      tagsPool: initialScan.tagsPool,
      coveredBrands,
      activeDirection,
      candidateCount: askCount,
      targetCount: need,
    });

    let candidates = [];
    try {
      const raw = await requestGeminiWeb(prompt, '"diffNote"', ROOT_DIR);
      candidates = extractJsonArray(raw);
      console.log(`收到候选 ${candidates.length} 条。`);
    } catch (err) {
      console.warn(`[警告] 第 ${round} 轮调用或解析失败: ${err.message}`);
      continue;
    }

    const { accepted, rejected } = filterByHardRules(candidates, rollingReferenceTitles, tagsPoolSet);
    for (const r of rejected) {
      console.log(`  [硬过滤剔除] ${r.title} | ${r.reason}`);
    }
    console.log(`硬规则通过: ${accepted.length} 条（剔除 ${rejected.length} 条）`);

    const reviewed = await runSemanticReview(accepted, rollingReferenceTitles, requestGeminiWeb);
    for (const item of reviewed) {
      if (selected.length >= TARGET_ADD_COUNT) break;
      selected.push(item);
      rollingReferenceTitles.push(item.title);
      const newTagStr = item.newTags.length > 0 ? ` | 新增标签: ${item.newTags.join(', ')}` : '';
      console.log(`  [入选 ${selected.length}/${TARGET_ADD_COUNT}] [${item.category || '?'}] ${item.title}`);
      console.log(`    复用标签: ${item.reusedTags.join(', ') || '无'}${newTagStr}`);
    }
  }

  if (selected.length === 0) {
    throw new Error('经过多轮生成与查重筛选，未获得任何可用标题，本次不修改 titles.json。');
  }

  if (selected.length < TARGET_ADD_COUNT) {
    console.warn(`[提示] 本次仅筛选出 ${selected.length}/${TARGET_ADD_COUNT} 条达标标题。`);
  }

  // 严格对齐 allbambooflooring/scripts/titles.json 待发布字段格式
  const newEntries = selected.map((item) => ({
    title: item.title,
    slug: '',
    published: false,
  }));

  if (DRY_RUN) {
    const preview = {
      generatedAt: getBeijingTimestamp(),
      directionUsed: activeDirection ? activeDirection.direction : 'default-prompt.md',
      selectedDetails: selected,
      wouldAppendToTitlesJson: newEntries,
    };
    writeJsonAtomic(PREVIEW_FILE, preview);
    console.log(`\n[试运行完成] 未修改 titles.json 与 tags-pool.json，预览结果已保存至: ${PREVIEW_FILE}`);
    return;
  }

  fs.copyFileSync(TITLES_FILE, TITLES_BACKUP_FILE);

  const updatedTitlesList = [...titlesList, ...newEntries];
  if (updatedTitlesList.length !== titlesList.length + newEntries.length) {
    throw new Error('条数校验异常，放弃写入！');
  }
  writeJsonAtomic(TITLES_FILE, updatedTitlesList);
  console.log(`\n[写入成功] 已向 titles.json 追加 ${newEntries.length} 条待发布标题。`);

  const filesToCommit = [TITLES_FILE, EXISTING_TITLES_FILE];
  if (activeDirection && activeDirectionIdx !== -1) {
    directions[activeDirectionIdx] = {
      ...activeDirection,
      status: 'used',
      usedAt: getBeijingTimestamp(),
    };
    writeJsonAtomic(DIRECTIONS_FILE, directions);
    filesToCommit.push(DIRECTIONS_FILE);
    console.log(`[方向更新] 已标记方向 "${activeDirection.id || activeDirectionIdx}" 为 used。`);
  }

  const finalScan = scanExistingTitlesAndTags(updatedTitlesList);
  saveExistingSnapshot(finalScan);

  gitCommitAndPush(filesToCommit, newEntries.length);
  console.log('=== 补标题任务完成 ===');
}

main().catch((err) => {
  console.error('自动补标题任务终止：', err);
  process.exit(1);
});
