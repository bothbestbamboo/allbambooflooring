import fs from 'node:fs';
import path from 'node:path';
import { execSync, spawn } from 'node:child_process';
import { chromium } from 'playwright';

const SITE_URL = 'https://allbambooflooring.com';
const POST_URL_PREFIX = 'posts';
const AUTO_GIT_PUSH = true;
const GEMINI_PROFILE_DIR = 'D:\\gemini-auto-polish\\gemini-profile';
const GEMINI_URL = 'https://gemini.google.com/app';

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

async function ensureDedicatedChrome() {
  const endpoint = 'http://127.0.0.1:9222';
  try {
    const res = await fetch(`${endpoint}/json/version`);
    if (res.ok) return endpoint;
  } catch (_) {}

  const chromePath = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
  fs.mkdirSync(GEMINI_PROFILE_DIR, { recursive: true });
  const child = spawn(
    chromePath,
    [
      '--remote-debugging-port=9222',
      `--user-data-dir=${GEMINI_PROFILE_DIR}`,
      '--no-first-run',
      '--no-default-browser-check',
      GEMINI_URL,
    ],
    { detached: true, stdio: 'ignore' }
  );
  child.unref();

  for (let i = 0; i < 15; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    try {
      const res = await fetch(`${endpoint}/json/version`);
      if (res.ok) return endpoint;
    } catch (_) {}
  }
  throw new Error('启动独立 Chrome 调试端口 9222 失败，请检查 Chrome 安装路径。');
}

function readClipboardText() {
  try {
    return execSync(
      'powershell -NoProfile -Command "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; Get-Clipboard -Raw"',
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }
    ).trim();
  } catch (_) {
    return '';
  }
}

async function requestGeminiWeb(prompt, requiredMarker = '"content"') {
  const endpoint = await ensureDedicatedChrome();
  const browser = await chromium.connectOverCDP(endpoint);
  let page = null;

  try {
    const context = browser.contexts()[0];
    page = await context.newPage();
    await page.goto(GEMINI_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(5000);

    if (page.url().includes('accounts.google.com')) {
      console.log('请在独立 Chrome 窗口中完成 Google 登录（最多等待 180 秒）...');
      await page.waitForURL((url) => !url.toString().includes('accounts.google.com'), { timeout: 180000 });
      await page.waitForTimeout(4000);
    }

    const selectors = ['div[contenteditable="true"]', '[role="textbox"]', 'rich-textarea div[contenteditable="true"]', 'textarea'];
    let inputBox = null;
    for (let round = 0; round < 8 && !inputBox; round++) {
      for (const sel of selectors) {
        const loc = page.locator(sel).last();
        if ((await loc.count()) > 0 && (await loc.isVisible().catch(() => false))) {
          inputBox = loc;
          break;
        }
      }
      if (!inputBox) await page.waitForTimeout(2000);
    }
    if (!inputBox) throw new Error('未找到网页版 Gemini 输入框。');

    await inputBox.click();
    await inputBox.fill(prompt).catch(async () => {
      await page.keyboard.insertText(prompt);
    });
    await page.waitForTimeout(600);

    const sendBtn = page.locator('button[aria-label*="Send"], button[aria-label*="发送"], button[aria-label*="Submit"]').last();
    if ((await sendBtn.count()) > 0 && (await sendBtn.isEnabled().catch(() => false))) {
      await sendBtn.click();
    } else {
      await page.keyboard.press('Enter');
    }

    console.log('[网页版 Gemini] 提示词已发送，等待生成（约 30~120 秒）...');
    await page.waitForTimeout(15000);

    const startTime = Date.now();
    let lastCodeText = '';
    let stableRounds = 0;

    while (Date.now() - startTime < 240000) {
      await page.waitForTimeout(3000);
      let currentCodeText = '';
      const codeCount = await page.locator('pre code, code').count();
      if (codeCount > 0) {
        currentCodeText = (await page.locator('pre code, code').nth(codeCount - 1).innerText().catch(() => '')).trim();
      }
      if (!currentCodeText) {
        const bodyText = (await page.locator('body').innerText().catch(() => '')).trim();
        if (bodyText.includes(requiredMarker)) currentCodeText = bodyText;
      }
      if (currentCodeText.length > 300 && currentCodeText === lastCodeText) {
        stableRounds += 1;
        if (stableRounds >= 3) break;
      } else {
        lastCodeText = currentCodeText;
        stableRounds = 0;
      }
    }

    const copyBtn = page.locator('button[aria-label*="Copy"], button[aria-label*="复制"]').last();
    if ((await copyBtn.count()) > 0 && (await copyBtn.isVisible().catch(() => false))) {
      await copyBtn.click().catch(() => {});
      await page.waitForTimeout(500);
      const clipText = readClipboardText();
      if (clipText && clipText.includes(requiredMarker)) return clipText;
    }
    if (lastCodeText && lastCodeText.includes(requiredMarker)) return lastCodeText;
    throw new Error('未能从网页版 Gemini 提取到有效 JSON。');
  } finally {
    if (page) await page.close().catch(() => {});
    await browser.close().catch(() => {});
  }
}

function extractJsonObject(rawText) {
  let cleaned = rawText.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  const firstBrace = cleaned.indexOf('{');
  const lastBrace = cleaned.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) cleaned = cleaned.slice(firstBrace, lastBrace + 1);
  return JSON.parse(cleaned);
}

function buildArticlePrompt(seedTitle, tagsPool, existingTitles) {
  const topicRule = seedTitle
    ? `Target Title / Topic: "${seedTitle}". Keep or optimize it so core keywords sit at the VERY BEGINNING.`
    : `Choose a high-intent B2B bamboo flooring / engineered bamboo topic for ${SITE_URL} avoiding: [${existingTitles.slice(-25).join(' | ')}]. Place core keywords at the VERY BEGINNING.`;

  return `
Write a comprehensive, ~1,500-word English blog post for ${SITE_URL} strictly following every rule below:

${topicRule}

Requirements:
1. GEO Optimization: Clear facts, verified industry specs, structured Markdown comparison/cost tables, and conclusion-first paragraphs right beneath headings.
2. Outline Internally Only: Plan a logical outline internally; DO NOT include any outline in the output.
3. Zero Citations: Strictly forbid [1], [2], [source], footnotes, or reference lists.
4. Heading Hierarchy: Use ONLY H2 (##) and concise H3 (###) headings (under 45 chars). NEVER use H1 (#) or H4 (####) in the article body.
5. Cover Image Prompt Only: Generate ONLY 1 hero cover image prompt (16:9 aspect ratio). Do NOT embed any images inside "content".
6. Writing Style & Banned Words: Natural, authoritative, zero AI clichés, no math formulas. Strictly FORBIDDEN: "ultimate guide", "elevate", "transform", "today's", "in the world of", "in conclusion".
7. SEO Description: ~30 words with core keywords at the very beginning.
8. Tags: Select 3 to 5 lowercase hyphenated tags, prioritizing reuse from the Existing Tag Pool below. Put any newly created tags in "newTags".
Existing Tag Pool: ${tagsPool.join(', ')}

CRITICAL OUTPUT RULE:
Output ONLY one valid JSON code block (\`\`\`json ... \`\`\`) with NO conversational text before or after:
{
  "title": "Keyword-first optimized title",
  "slug": "lowercase-hyphenated-url-slug-without-md",
  "description": "30-word SEO description with core keywords at the very beginning",
  "tags": ["bamboo-flooring", "tag-2", "tag-3"],
  "newTags": [],
  "heroImagePrompt": "Detailed English 16:9 hero cover image prompt",
  "content": "Full ~1500-word Markdown body (no YAML frontmatter, no H1, no inline images, with Markdown tables)"
}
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
      const rawText = await requestGeminiWeb(prompt, '"content"');
      const obj = extractJsonObject(rawText);
      if (!obj.title || !obj.content || obj.content.trim().length < 500) {
        throw new Error('返回的 JSON 缺少 title/content 或正文过短');
      }
      if (String(obj.slug || '').includes('lowercase-hyphenated-url-slug')) {
        throw new Error('检测到模板占位词');
      }
      parsed = obj;
      break;
    } catch (err) {
      console.warn(`[网页版 Gemini] 第 ${attempt} 次失败: ${err.message}`);
    }
  }
  if (!parsed) throw new Error('网页版 Gemini 生成失败，终止发布。');

  const finalTitle = repairCorruptedSymbols(parsed.title.trim());
  const finalDesc = repairCorruptedSymbols((parsed.description || finalTitle).trim());
  const finalBody = repairCorruptedSymbols(sanitizeMarkdownBody(parsed.content));
  const heroPrompt = repairCorruptedSymbols((parsed.heroImagePrompt || '').trim());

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
