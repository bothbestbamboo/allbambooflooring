import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';

const SITE_URL = '[https://allbambooflooring.com](https://allbambooflooring.com)';
const POST_URL_PREFIX = 'posts';
const AUTO_GIT_PUSH = true;

const ROOT_DIR = process.cwd();
const BLOG_DIR = path.join(ROOT_DIR, 'src', 'content', 'posts');
const IMAGE_DIR = path.join(ROOT_DIR, 'src', 'assets', 'images', 'gallery');
const TITLES_FILE = path.join(ROOT_DIR, 'scripts', 'titles.json');
const TAGS_POOL_FILE = path.join(ROOT_DIR, 'scripts', 'tags-pool.json');
const PROMPTS_LOG_FILE = path.join(ROOT_DIR, 'scripts', 'image-prompts.md');
const URL_LOG_FILE = path.join(ROOT_DIR, 'scripts', 'published-urls.csv');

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

fs.mkdirSync(BLOG_DIR, { recursive: true });
fs.mkdirSync(IMAGE_DIR, { recursive: true });
fs.mkdirSync(path.dirname(TITLES_FILE), { recursive: true });

function isTaskPending(item) {
  if (!item) return false;
  if (item.published === true) return false;
  if (item.published === false) return true;
  return !item.title || !item.title.trim() || !item.slug || !item.slug.trim();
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

function stripJpegExif(buffer) {
  if (buffer.length < 2 || buffer[0] !== 0xff || buffer[1] !== 0xd8) return buffer;
  const chunks = [buffer.subarray(0, 2)];
  let offset = 2;
  while (offset < buffer.length) {
    if (buffer[offset] !== 0xff) {
      chunks.push(buffer.subarray(offset));
      break;
    }
    const marker = buffer[offset + 1];
    if (marker === 0xda || marker === 0xd9) {
      chunks.push(buffer.subarray(offset));
      break;
    }
    const segmentLength = buffer.readUInt16BE(offset + 2);
    const nextOffset = offset + 2 + segmentLength;
    if (marker !== 0xe1) chunks.push(buffer.subarray(offset, nextOffset));
    offset = nextOffset;
  }
  return Buffer.concat(chunks);
}

function repairCorruptedSymbols(text) {
  if (!text) return '';
  return String(text)
    .replace(/(\d+(?:\.\d+)?)\uFFFD+([CF]\b)/g, '$1°$2')
    .replace(/\uFFFD+(\d+(?:\.\d+)?\s*(?:°[CF]|mm|cm|%|kg\/m3|bar|PSI))/gi, '±$1')
    .replace(/(\d+(?:\.\d+)?)\uFFFD+C(\d+(?:\.\d+)?)/g, '$1–$2')
    .replace(/(\d+(?:\.\d+)?)\uFFFD+(\d+(?:\.\d+)?)/g, '$1–$2')
    .replace(/([a-zA-Z])\uFFFD+([a-zA-Z])/g, '$1—$2')
    .replace(/\uFFFD+/g, '');
}

function sanitizeMarkdownBody(md) {
  return String(md || '')
    .replace(/\s*\[\d+(?:,\s*\d+)*\]/g, '')
    .replace(/\s*【\d+】/g, '')
    .replace(/^#\s+.*$/m, '')
    .replace(/^####+\s+(.+)$/gm, '**$1**')
    .replace(/!\[[^\]]*\]\([^)]*-hero\.jpe?g\)\s*/gi, '')
    .replace(/\bultimate guide\b/gi, 'complete technical breakdown')
    .replace(/\bin the world of\b/gi, 'across')
    .replace(/\btoday's\b/gi, 'modern')
    .replace(/\bin conclusion,?\s*/gi, '')
    .replace(/\belevate\b/gi, 'improve')
    .replace(/\btransform\b/gi, 'upgrade')
    .trim();
}

function syncAndLoadTagsPool() {
  const existingPool = fs.existsSync(TAGS_POOL_FILE)
    ? JSON.parse(fs.readFileSync(TAGS_POOL_FILE, 'utf-8'))
    : [...DEFAULT_TAGS_POOL];

  const tagSet = new Set(existingPool.map((t) => sanitizeSlug(t)).filter(Boolean));
  if (fs.existsSync(BLOG_DIR)) {
    const postFiles = fs.readdirSync(BLOG_DIR).filter((f) => /\.(md|mdx)$/i.test(f));
    for (const file of postFiles) {
      const content = fs.readFileSync(path.join(BLOG_DIR, file), 'utf-8');
      const fmMatch = content.match(/^---\s*\r?\n([\s\S]*?)\r?\n---/);
      if (!fmMatch) continue;
      const fm = fmMatch[1];

      const inlineMatch = fm.match(/^tags:\s*\[([^\]]*)\]/m);
      if (inlineMatch) {
        inlineMatch[1].split(',').map((t) => sanitizeSlug(t.replace(/['"]/g, ''))).filter(Boolean).forEach((t) => tagSet.add(t));
      }
      const blockMatch = fm.match(/^tags:\s*\r?\n((?:\s*-\s*.+\r?\n?)+)/m);
      if (blockMatch) {
        blockMatch[1].split(/\r?\n/).map((line) => sanitizeSlug(line.replace(/^\s*-\s*/, '').replace(/['"]/g, ''))).filter(Boolean).forEach((t) => tagSet.add(t));
      }
    }
  }
  const syncedPool = Array.from(tagSet).sort();
  fs.writeFileSync(TAGS_POOL_FILE, JSON.stringify(syncedPool, null, 2) + '\n', 'utf-8');
  return syncedPool;
}

function createPlaceholderImage(outputPath) {
  if (fs.existsSync(outputPath)) return;
  const existingFiles = fs.existsSync(IMAGE_DIR)
    ? fs.readdirSync(IMAGE_DIR).filter((f) => /\.(jpe?g|png|webp)$/i.test(f))
    : [];
  const placeholder = existingFiles.find((f) => /^placeholder\.jpe?g$/i.test(f))
    || existingFiles.find((f) => /\.jpe?g$/i.test(f))
    || existingFiles[0];

  if (!placeholder) {
    throw new Error(`未在 ${IMAGE_DIR} 找到 placeholder.jpg 或任何可用图片，终止发布。`);
  }
  const raw = fs.readFileSync(path.join(IMAGE_DIR, placeholder));
  fs.writeFileSync(outputPath, stripJpegExif(raw));
  const now = new Date();
  fs.utimesSync(outputPath, now, now);
  console.log(`[占位封面] ${placeholder} -> ${path.basename(outputPath)}`);
}

async function requestGeminiWeb(prompt, requiredMarker = '[[BODY]]') {
  const { requestGeminiWeb: sharedRequest } = await import('file:///D:/gemini-auto-polish/gemini-web-client.mjs');
  return await sharedRequest(prompt, requiredMarker, process.cwd());
}

function cleanSingleLine(val) {
  return String(val || '')
    .replace(/^```[a-z]*\s*/i, '')
    .replace(/\s*```$/g, '')
    .replace(/^["'“”`]+|["'“”`]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseTagList(raw) {
  if (Array.isArray(raw)) {
    return raw.map((t) => sanitizeSlug(t)).filter(Boolean);
  }
  const str = cleanSingleLine(raw);
  if (!str || /^(?:none|n\/a|null|无|-)$/i.test(str)) return [];
  return str
    .replace(/^\[|\]$/g, '')
    .split(/[,，;|/\r\n]+/)
    .map((t) => sanitizeSlug(t.replace(/^[-*•\s]+/, '').replace(/['"`]/g, '')))
    .filter((t) => t && t !== 'none' && t !== 'na');
}

function extractJsonObjectFallback(rawText) {
  let cleaned = String(rawText || '').replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  const firstBrace = cleaned.indexOf('{');
  const lastBrace = cleaned.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    cleaned = cleaned.slice(firstBrace, lastBrace + 1);
  }
  return JSON.parse(cleaned);
}

function parseArticleResponse(rawText) {
  const cleaned = String(rawText || '')
    .replace(/^\s*```(?:markdown|md|text|txt)?\s*\r?\n/i, '')
    .replace(/\r?\n```\s*$/g, '')
    .trim();

  // 主格式 [[KEY]]，同时兼容被 Markdown 吞字后的 =KEY= / ===KEY=== / @@KEY@@
  const headerRegex =
    /^[ \t]*(?:#+\s*)?(?:\*\*|__)?(?:\[\[|={1,3}|@@)\s*(TITLE|SLUG|DESCRIPTION|TAGS|NEW_TAGS|HERO_IMAGE_PROMPT|BODY|CONTENT|END)\s*(?:\]\]|={1,3}|@@)(?:\*\*|__)?[ \t]*(.*)$/gim;

  const matches = [...cleaned.matchAll(headerRegex)];
  if (matches.length > 0) {
    const sections = {};
    for (let i = 0; i < matches.length; i++) {
      const key = matches[i][1].toUpperCase();
      if (key === 'END') break;
      const inlineVal = (matches[i][2] || '').trim();
      const contentStart = matches[i].index + matches[i][0].length;
      const contentEnd = i + 1 < matches.length ? matches[i + 1].index : cleaned.length;
      const blockVal = cleaned.slice(contentStart, contentEnd).trim();
      sections[key] = [inlineVal, blockVal].filter(Boolean).join('\n').trim();
    }

    const bodyText = (sections.BODY || sections.CONTENT || '')
      .replace(/\r?\n```\s*$/g, '')
      .trim();

    if (sections.TITLE && bodyText) {
      return {
        title: cleanSingleLine(sections.TITLE),
        slug: cleanSingleLine(sections.SLUG || ''),
        description: cleanSingleLine(sections.DESCRIPTION || ''),
        tags: parseTagList(sections.TAGS),
        newTags: parseTagList(sections.NEW_TAGS),
        heroImagePrompt: cleanSingleLine(sections.HERO_IMAGE_PROMPT || ''),
        content: bodyText,
      };
    }
  }

  // 兜底兼容：若模型仍返回 JSON，直接自动解析
  const obj = extractJsonObjectFallback(cleaned);
  return {
    title: cleanSingleLine(obj.title),
    slug: cleanSingleLine(obj.slug || ''),
    description: cleanSingleLine(obj.description || ''),
    tags: parseTagList(obj.tags),
    newTags: parseTagList(obj.newTags),
    heroImagePrompt: cleanSingleLine(obj.heroImagePrompt || ''),
    content: String(obj.content || obj.body || '').trim(),
  };
}

function buildArticlePrompt(seedTitle, tagsPool, existingTitles) {
  const topicRule = seedTitle
    ? `Target Title / Topic: "${seedTitle}". Keep or refine it so the core keywords appear at the very beginning.`
    : `Select a practical, high-intent B2B bamboo flooring or engineered bamboo topic for ${SITE_URL} that differs from these existing posts: [${existingTitles.slice(-25).join(' | ')}]. Place the core keywords at the very beginning of the title.`;

  return `
You are a technical bamboo flooring editor writing an original, ~1,500-word English blog post for ${SITE_URL}.

${topicRule}

Editorial Guidelines:
1. GEO Structure: Open each main section with a direct conclusion-first takeaway, include realistic industry specifications, and add 1–2 structured Markdown comparison or cost tables.
2. No Visible Outline: Plan your structure internally and begin directly with the article body.
3. Clean References: Omit inline citation brackets such as [1], [2], [source], footnotes, or reference lists.
4. Heading Hierarchy: Use only H2 (##) and concise H3 (###) headings (under 45 characters). Avoid H1 (#) and H4 (####) inside the article body.
5. Single Cover Image Prompt: Provide one detailed 16:9 English hero cover image prompt. Do not embed image links inside the article body.
6. Tone & Word Choice: Write in a clear, grounded B2B style without math formulas or clichés ("ultimate guide", "elevate", "transform", "today's", "in the world of", "in conclusion").
7. SEO Description: Around 30 words, starting with the core keywords.
8. Tags: Choose 3 to 5 lowercase hyphenated tags, preferring reuse from the Existing Tag Pool below. List any newly created tags under NEW_TAGS (or write "none").
Existing Tag Pool: ${tagsPool.join(', ')}

Output Format:
Reply in plain text using the exact section markers below (do not use JSON):

[[TITLE]]
Keyword-first article title here
[[SLUG]]
lowercase-hyphenated-url-slug
[[DESCRIPTION]]
Concise 30-word SEO description starting with core keywords
[[TAGS]]
bamboo-flooring, tag-2, tag-3
[[NEW_TAGS]]
none
[[HERO_IMAGE_PROMPT]]
Detailed 16:9 photorealistic architectural photography prompt for the cover image
[[BODY]]
Full ~1,500-word Markdown article body here (no YAML frontmatter, no H1, no inline images, with structured Markdown tables)
[[END]]
`.trim();
}

function pushToGitHub(slug) {
  try {
    console.log('[Git] 正在提交并推送到 GitHub...');
    execSync('git add .', { stdio: 'inherit' });
    const status = execSync('git status --porcelain', { encoding: 'utf8' }).trim();
    if (status) execSync(`git commit -m "chore(blog): auto publish ${slug}"`, { stdio: 'inherit' });
    execSync('git pull --rebase origin master', { stdio: 'inherit', timeout: 60000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_EDITOR: 'true' } });
    execSync('git push origin master', { stdio: 'inherit', timeout: 60000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
    console.log('[Git] 推送成功！');
  } catch (err) {
    console.error('[Git] 自动推送失败，可稍后手动推送：', err.message);
  }
}

async function main() {
  const titles = fs.existsSync(TITLES_FILE) ? JSON.parse(fs.readFileSync(TITLES_FILE, 'utf-8')) : [];
  const targetIndex = titles.findIndex(isTaskPending);
  if (targetIndex === -1) {
    console.log('所有标题均已发布完毕，本次跳过。');
    return;
  }

  const target = titles[targetIndex];
  const seedTitle = (target.title || target.topicHint || target.topic || '').trim();
  const tagsPool = syncAndLoadTagsPool();
  const today = new Date(Date.now() + 8 * 3600 * 1000).toISOString().split('T')[0];
  const existingTitles = titles.filter((i) => !isTaskPending(i) && i.title).map((i) => i.title.trim());

  console.log(`[准备生成] ${SITE_URL} | 标题: ${seedTitle || '自动选题'}`);
  const prompt = buildArticlePrompt(seedTitle, tagsPool, existingTitles);

  let parsed = null;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      console.log(`[网页版 Gemini] 第 ${attempt}/2 次尝试...`);
      const rawText = await requestGeminiWeb(prompt, '[[BODY]]');
      const obj = parseArticleResponse(rawText);
      if (!obj.title || !obj.content || obj.content.trim().length < 500) {
        throw new Error('返回内容缺少标题/正文或正文过短');
      }
      if (
        String(obj.slug || '').includes('lowercase-hyphenated-url-slug') ||
        String(obj.title || '').includes('Keyword-first article title here')
      ) {
        throw new Error('检测到模板占位词');
      }
      parsed = obj;
      break;
    } catch (err) {
      console.warn(`[网页版 Gemini] 第 ${attempt} 次失败: ${err.message}`);
      if (err.code === 'PREFLIGHT_FAILED' || err.code === 'QUOTA_LIMIT') {
        throw err;
      }
    }
  }
  if (!parsed) throw new Error('网页版 Gemini 生成失败，终止发布。');

  const finalTitle = repairCorruptedSymbols(parsed.title.trim());
  const finalDesc = repairCorruptedSymbols((parsed.description || finalTitle).trim());
  const finalBody = repairCorruptedSymbols(sanitizeMarkdownBody(parsed.content));
  const heroPrompt = repairCorruptedSymbols(
    (
      parsed.heroImagePrompt ||
      `Photorealistic 16:9 architectural interior photograph illustrating ${finalTitle}, warm natural daylight, clean wood and bamboo textures, no text or watermarks`
    ).trim()
  );

  let slug = (target.slug ? sanitizeSlug(target.slug) : sanitizeSlug(parsed.slug || finalTitle)) || `post-${today}`;
  let counter = 2;
  while (fs.existsSync(path.join(BLOG_DIR, `${slug}.md`))) {
    slug = `${sanitizeSlug(parsed.slug || finalTitle)}-${counter}`;
    counter++;
  }

  const cleanTags = Array.isArray(parsed.tags) && parsed.tags.length > 0
    ? parsed.tags.map((t) => sanitizeSlug(t)).filter(Boolean).slice(0, 5)
    : ['bamboo-flooring', 'buyer-guide'];

  const heroFileName = `${slug}-hero.jpg`;
  createPlaceholderImage(path.join(IMAGE_DIR, heroFileName));

  const frontmatter = [
    '---',
    `title: ${JSON.stringify(finalTitle)}`,
    `published: ${today}`,
    'pinned: false',
    `description: ${JSON.stringify(finalDesc)}`,
    `tags: ${JSON.stringify(cleanTags)}`,
    'category: "Bamboo Flooring"',
    'draft: false',
    `image: "../../assets/images/gallery/${heroFileName}"`,
    '---',
    '',
    finalBody,
    '',
  ].join('\n');

  const fullMdPath = path.join(BLOG_DIR, `${slug}.md`);
  fs.writeFileSync(fullMdPath, frontmatter, 'utf-8');
  console.log(`[博文已保存] ${fullMdPath}`);

  const usedModel = 'gemini-web-account';
  const promptBlock = [
    `## ${today} | ${finalTitle}`,
    `- **博文文件**: \`src/content/posts/${slug}.md\``,
    `- **图片存放目录**: \`src/assets/images/gallery/\``,
    `- **生成模型**: \`${usedModel}\``,
    '',
    `### 封面图文件名: \`${heroFileName}\` (16:9)`,
    '```text',
    heroPrompt,
    '```',
    '',
    '---',
    '',
  ].join('\n');

  const existingPrompts = fs.existsSync(PROMPTS_LOG_FILE) ? fs.readFileSync(PROMPTS_LOG_FILE, 'utf-8') : '';
  fs.writeFileSync(PROMPTS_LOG_FILE, `${promptBlock}${existingPrompts}`, 'utf-8');

  const extraTags = [...cleanTags, ...(Array.isArray(parsed.newTags) ? parsed.newTags : [])]
    .map((t) => sanitizeSlug(t))
    .filter((t) => t && !tagsPool.includes(t));
  if (extraTags.length > 0) {
    const updatedPool = Array.from(new Set([...tagsPool, ...extraTags])).sort();
    fs.writeFileSync(TAGS_POOL_FILE, JSON.stringify(updatedPool, null, 2) + '\n', 'utf-8');
  }

  titles[targetIndex] = {
    title: finalTitle,
    slug,
    published: true,
    model: usedModel,
  };
  fs.writeFileSync(TITLES_FILE, JSON.stringify(titles, null, 2) + '\n', 'utf-8');

  const generatedUrl = `${SITE_URL}/${POST_URL_PREFIX}/${slug}/`;
  if (!fs.existsSync(URL_LOG_FILE)) fs.writeFileSync(URL_LOG_FILE, '日期,标题,Slug,URL\n', 'utf-8');
  fs.appendFileSync(URL_LOG_FILE, `${today},"${finalTitle.replaceAll('"', '""')}",${slug},${generatedUrl}\n`, 'utf-8');
  console.log(`[队列与URL已更新] ${generatedUrl}`);

  if (AUTO_GIT_PUSH) pushToGitHub(slug);
}

main().catch((err) => {
  console.error('自动化执行出错:', err);
  process.exit(1);
});
