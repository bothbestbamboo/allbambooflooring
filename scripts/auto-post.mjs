import { GoogleGenAI } from '@google/genai';
import fs from 'node:fs';
import path from 'node:path';

// ====== 1. 基础配置 ======
const SITE_URL = 'https://allbambooflooring.com';
const POST_URL_PREFIX = 'posts';                   // 网站博文 URL 前缀
const BLOG_DIR = 'src/content/posts';              // Astro 博文目录
const IMAGE_DIR = 'src/assets/images/gallery';     // 图片保存目录
const TITLES_FILE = 'scripts/titles.json';         // 待写标题清单
const TAGS_POOL_FILE = 'scripts/tags-pool.json';   // 独立标签池文件（全自动同步）
const PROMPTS_LOG_FILE = 'scripts/image-prompts.md'; // 英文生图提示词清单
const URL_LOG_FILE = 'scripts/published-urls.csv'; // 已发布 URL 记录表
// ========================

const DEFAULT_TAGS_POOL = [
  'ambient-bamboo',
  'bamboo-decking',
  'bamboo-flooring',
  'bamboo-panels',
  'bamboo-plywood',
  'bamboo-veneer',
  'bamboo-vs-vinyl',
  'buyer-guide',
  'cabinet-making',
  'cali-floors-bamboo',
  'cnc-machining',
  'dasso-bamboo',
  'edge-banding',
  'floor-maintenance',
  'floor-restoration',
  'flooring-cost',
  'formaldehyde-emissions',
  'hardwood-alternative',
  'home-depot-bamboo',
  'humidity-control',
  'indoor-air-quality',
  'machining-parameters',
  'plyboo-bamboo',
  'quality-control',
  'strand-woven-bamboo',
  'sustainable-flooring',
  'waterproof-flooring',
  'woodpecker-bamboo',
];

// 模型优先级队列：主力 gemini-4-hydrogen (HIGH) -> 次选 gemini-3.8-flash (HIGH) -> 兜底 deepseek-flash
const MODEL_CHAIN = [
  { provider: 'gemini', model: 'gemini-4-hydrogen', retries: 3, thinkingLevel: 'HIGH' },
  { provider: 'gemini', model: 'gemini-3.8-flash', retries: 3, thinkingLevel: 'HIGH' },
  { provider: 'deepseek', model: 'deepseek-flash', retries: 3 },
];

const GEMINI_API_KEY = process.env.GEMINI_API_KEY || '';
const DEEPSEEK_API_KEY = process.env.DEEPSEEK_API_KEY || '';

const ai = new GoogleGenAI({
  apiKey: GEMINI_API_KEY,
  httpOptions: { timeout: 150000 }, // 150 秒超时，适配 HIGH 思考等级与长文生成
});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const DEEPSEEK_JSON_INSTRUCTION = `
Return ONLY one valid JSON object (no Markdown code fences, no commentary) with exactly this structure:
{
  "slug": "lowercase-hyphenated-english-url-slug-without-.md",
  "newTags": ["any-new-tags-not-in-existing-pool"],
  "heroImagePrompt": "detailed English prompt for a 16:9 hero cover image",
  "inlineImages": [
    { "index": 1, "prompt": "detailed English prompt for the first 16:9 inline image" }
  ],
  "markdownContent": "complete Markdown file starting with YAML frontmatter and the full article body; use {{SLUG}} placeholder in all .jpg image paths"
}
All fields are required. Ensure JSON strings are properly escaped, especially newlines inside markdownContent.
`;

function getErrorStatus(err) {
  return err?.status ?? err?.response?.status ?? err?.code;
}

function isTemporaryError(err) {
  const status = Number(getErrorStatus(err));
  const msg = String(err?.message || err || '');
  if ([429, 500, 502, 503, 504].includes(status)) return true;
  return [
    '503',
    '429',
    '500',
    '502',
    '504',
    'UNAVAILABLE',
    'high demand',
    'timeout',
    'ETIMEDOUT',
    'ECONNRESET',
    'fetch failed',
    'rate limit',
    'overloaded',
  ].some((s) => msg.toLowerCase().includes(s.toLowerCase()));
}

function extractGeminiText(textResponse) {
  const parts = textResponse?.candidates?.[0]?.content?.parts || [];
  const text = parts
    .filter((part) => !part.thought)
    .map((part) => part.text || '')
    .join('')
    .trim() || String(textResponse?.text || '').trim();

  if (!text) {
    throw new Error('Gemini 返回内容为空');
  }
  return text;
}

async function callGeminiWithRetry(model, params, maxRetries = 3, thinkingLevel) {
  let lastError;

  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      const requestConfig = {
        ...(params.config || {}),
        maxOutputTokens: params.config?.maxOutputTokens ?? 16384,
      };

      if (thinkingLevel) {
        requestConfig.thinkingConfig = { thinkingLevel };
      }

      console.log(
        `正在调用模型: ${model}${thinkingLevel ? ` [思考等级: ${thinkingLevel}]` : ''} (第 ${attempt}/${maxRetries} 次)...`
      );

      const textResponse = await ai.models.generateContent({
        model,
        contents: params.contents,
        config: requestConfig,
      });

      return extractGeminiText(textResponse);
    } catch (err) {
      lastError = err;
      const temporary = isTemporaryError(err);

      console.warn(
        `模型 ${model} 第 ${attempt}/${maxRetries} 次失败：${String(err?.message || err).slice(0, 180)}`
      );

      if (!temporary) {
        console.warn(`模型 ${model} 返回不可重试错误，直接切换下一模型。`);
        break;
      }

      if (attempt >= maxRetries) break;

      const waitMs = Math.min(1000 * 2 ** (attempt - 1), 30000) + Math.floor(Math.random() * 500);
      console.warn(`将在 ${waitMs} ms 后重试...`);
      await sleep(waitMs);
    }
  }

  throw lastError;
}

async function callDeepSeekWithRetry(model, prompt, maxRetries = 3) {
  if (!DEEPSEEK_API_KEY) {
    throw new Error('缺少环境变量 DEEPSEEK_API_KEY');
  }

  const deepSeekPrompt = `${prompt}\n\n${DEEPSEEK_JSON_INSTRUCTION}`;
  let lastError;

  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      console.log(`正在调用模型: ${model} (第 ${attempt}/${maxRetries} 次)...`);

      const response = await fetch('https://api.deepseek.com/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${DEEPSEEK_API_KEY}`,
        },
        body: JSON.stringify({
          model,
          messages: [
            {
              role: 'system',
              content:
                'You are a senior B2B bamboo flooring and engineered bamboo panel specialist. Return only valid JSON as requested.',
            },
            { role: 'user', content: deepSeekPrompt },
          ],
          temperature: 0.7,
          max_tokens: 8192,
          response_format: { type: 'json_object' },
        }),
        signal: AbortSignal.timeout(150000),
      });

      if (!response.ok) {
        const errText = await response.text();
        const err = new Error(`DeepSeek HTTP ${response.status}: ${errText.slice(0, 300)}`);
        err.status = response.status;
        throw err;
      }

      const data = await response.json();
      const text = data?.choices?.[0]?.message?.content?.trim();

      if (!text) {
        throw new Error('DeepSeek 返回内容为空');
      }

      return text;
    } catch (err) {
      lastError = err;
      const temporary = isTemporaryError(err);

      console.warn(
        `模型 ${model} 第 ${attempt}/${maxRetries} 次失败：${String(err?.message || err).slice(0, 180)}`
      );

      if (!temporary) {
        console.warn(`模型 ${model} 返回不可重试错误，直接切换下一模型。`);
        break;
      }

      if (attempt >= maxRetries) break;

      const waitMs = Math.min(1000 * 2 ** (attempt - 1), 30000) + Math.floor(Math.random() * 500);
      console.warn(`将在 ${waitMs} ms 后重试...`);
      await sleep(waitMs);
    }
  }

  throw lastError;
}

async function generateArticleWithFallback(params) {
  let lastError;

  for (const tier of MODEL_CHAIN) {
    try {
      if (tier.provider === 'gemini') {
        const rawText = await callGeminiWithRetry(
          tier.model,
          params,
          tier.retries,
          tier.thinkingLevel
        );
        return { rawText, usedModel: tier.model };
      }

      if (tier.provider === 'deepseek') {
        const rawText = await callDeepSeekWithRetry(tier.model, params.contents, tier.retries);
        return { rawText, usedModel: tier.model };
      }

      throw new Error(`未知模型提供方: ${tier.provider}`);
    } catch (err) {
      lastError = err;
      console.warn(`模型 ${tier.model} 持续失败，自动切换至下一个备用模型...`);
    }
  }

  throw lastError || new Error('所有模型均调用失败');
}

function parseJsonResponse(rawText) {
  let text = String(rawText || '').trim();

  text = text
    .replace(/^```(?:json|markdown|md)?\s*\n?/i, '')
    .replace(/\n?```\s*$/i, '')
    .trim();

  const firstBrace = text.indexOf('{');
  const lastBrace = text.lastIndexOf('}');

  if (firstBrace !== -1 && lastBrace > firstBrace) {
    text = text.slice(firstBrace, lastBrace + 1);
  }

  return JSON.parse(text);
}

function sanitizeSlug(rawText) {
  return String(rawText || '')
    .toLowerCase()
    .trim()
    .replace(/\.md$/i, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

// 自动扫描全站所有博文 Frontmatter 中的 tags，并与 scripts/tags-pool.json 双向合并同步
function syncAndLoadTagsPool() {
  const existingPool = fs.existsSync(TAGS_POOL_FILE)
    ? JSON.parse(fs.readFileSync(TAGS_POOL_FILE, 'utf-8'))
    : [...DEFAULT_TAGS_POOL];

  const tagSet = new Set(existingPool.map((t) => sanitizeSlug(t)).filter(Boolean));

  // 扫描 src/content/posts 下所有 .md / .mdx 文件的 tags 字段
  if (fs.existsSync(BLOG_DIR)) {
    const postFiles = fs.readdirSync(BLOG_DIR).filter((f) => /\.(md|mdx)$/i.test(f));
    for (const file of postFiles) {
      const content = fs.readFileSync(path.join(BLOG_DIR, file), 'utf-8');
      const fmMatch = content.match(/^---\s*\r?\n([\s\S]*?)\r?\n---/);
      if (!fmMatch) continue;
      const fm = fmMatch[1];

      // 匹配单行数组格式: tags: ["tag-1", "tag-2"] 或 tags: [tag-1, tag-2]
      const inlineMatch = fm.match(/^tags:\s*\[([^\]]*)\]/m);
      if (inlineMatch) {
        inlineMatch[1]
          .split(',')
          .map((t) => sanitizeSlug(t.replace(/['"]/g, '')))
          .filter(Boolean)
          .forEach((t) => tagSet.add(t));
      }

      // 匹配多行列表格式:
      // tags:
      //   - tag-1
      const blockMatch = fm.match(/^tags:\s*\r?\n((?:\s*-\s*.+\r?\n?)+)/m);
      if (blockMatch) {
        blockMatch[1]
          .split(/\r?\n/)
          .map((line) => line.replace(/^\s*-\s*/, '').replace(/['"]/g, ''))
          .map((t) => sanitizeSlug(t))
          .filter(Boolean)
          .forEach((t) => tagSet.add(t));
      }
    }
  }

  const syncedPool = Array.from(tagSet).sort();
  fs.writeFileSync(TAGS_POOL_FILE, JSON.stringify(syncedPool, null, 2), 'utf-8');
  console.log(`标签池已与全站博文自动同步，当前共 ${syncedPool.length} 个标签。`);
  return syncedPool;
}

// 创建临时占位图（复制图库中已有图片，确保手工替换前 Astro 构建不会报找不到文件错误）
function createPlaceholderImage(outputPath) {
  if (fs.existsSync(outputPath)) return;

  const existingFiles = fs.existsSync(IMAGE_DIR)
    ? fs.readdirSync(IMAGE_DIR).filter((f) => /\.(jpe?g|png|webp)$/i.test(f))
    : [];

  if (existingFiles.length > 0) {
    const preferred = existingFiles.find((f) => /\.jpe?g$/i.test(f)) || existingFiles[0];
    fs.copyFileSync(path.join(IMAGE_DIR, preferred), outputPath);
    console.log(`已生成占位图（待手工替换）: ${outputPath}`);
  } else {
    console.warn(`警告: ${IMAGE_DIR} 中暂无现有图片可作占位符，请尽快放入 ${outputPath}`);
  }
}

async function run() {
  const titles = JSON.parse(fs.readFileSync(TITLES_FILE, 'utf-8'));
  const target = titles.find((item) => !item.published);

  if (!target) {
    console.log('所有标题均已发布完毕，本次跳过。');
    return;
  }

  // 每次执行前先自动同步全站现有文章的标签到 scripts/tags-pool.json
  const tagsPool = syncAndLoadTagsPool();
  const today = new Date(Date.now() + 8 * 3600 * 1000).toISOString().split('T')[0];

  console.log(`开始处理标题: ${target.title}`);

  // 2. 完整写作提示词
  const articlePrompt = `
Write a comprehensive, ~1,500-word English blog post in pure Markdown format based on the following title and strict rules:

Title: ${target.title}

Requirements:
1. GEO Optimization: Structure the article for Generative Engine Optimization (GEO) with clear facts, verified industry data, structured comparison tables, and conclusion-first paragraphs so AI search engines directly cite and recommend the content.
2. Outline & Verification: Plan a logical outline internally before writing and ensure any cited figures or specs are industry-verified. Strictly DO NOT include the outline in the final output.
3. Clean Formatting (Zero Citations): Strictly forbid any form of inline citations, reference brackets (e.g., [1], [2], [source]), footnotes, or reference lists. Keep the Markdown completely clean.
4. Filename / Slug: Generate a concise, keyword-rich lowercase hyphenated English URL slug (without the .md extension) for this post.
5. Heading Hierarchy: Use H2 (##) and H3 (###) headings only. Never use H4 (####). Keep H3 headings concise so they never wrap onto multiple lines.
6. Image Prompts & Placement: Decide the appropriate number of inline content images (typically 2 to 3) to illustrate key sections, plus 1 hero cover image. Provide detailed English image generation prompts in 16:9 aspect ratio for every image (well-known product brand logos or clean product labels/text may be shown where appropriate). Embed the inline images sequentially in the Markdown body using the exact .jpg path format:
   ![Descriptive Alt Text](../../assets/images/gallery/{{SLUG}}-1.jpg)
   ![Descriptive Alt Text](../../assets/images/gallery/{{SLUG}}-2.jpg)
7. Exact YAML Frontmatter Template: Start the Markdown file directly with this exact Frontmatter structure:
---
title: "${target.title}"
published: ${today}
pinned: false
description: "Write a ~30-word SEO description with the core keywords at the very beginning."
tags: ["tag-1", "tag-2", "tag-3"]
category: "Bamboo Flooring"
draft: false
image: "../../assets/images/gallery/{{SLUG}}-hero.jpg"
---
8. Writing Style & Banned Words: Focus on the title while adding practical industry context so it reads naturally and professionally. Zero AI traces, no math formulas, and strictly DO NOT use these words or phrases anywhere: "ultimate guide", "elevate", "transform", "today's", "in the world of", "in conclusion". Use precise vocabulary, varied sentence rhythm, high information density, concrete details, and clear logic.
9. Title & Description SEO: Keep core keywords at the very beginning of the title and the ~30-word description.
10. Hero Image Rule: The hero cover image ({{SLUG}}-hero.jpg) belongs ONLY in the Frontmatter "image" field and MUST NOT appear inside the article body.
11. GEO Structure: Present clear facts, tabular parameters/cost breakdowns, and lead each section with the direct conclusion.
12. SEO Tags & Tag Pool: Generate 3 to 5 lowercase hyphenated tags: include 1 core product category tag (e.g., bamboo-flooring), 1–2 process/attribute tags, and 1 application or comparison tag. Prioritize reusing tags from the existing tag pool below and avoid single-use ultra-long-tail tags. Only create a new tag if genuinely necessary, and list any newly created tags in the "newTags" field.
Existing Tag Pool: ${tagsPool.join(', ')}
`;

  // 3. 调用模型链生成博文与图片提示词
  const { rawText, usedModel } = await generateArticleWithFallback({
    contents: articlePrompt,
    config: {
      responseMimeType: 'application/json',
      responseSchema: {
        type: 'OBJECT',
        properties: {
          slug: {
            type: 'STRING',
            description: 'Lowercase hyphenated English URL slug containing core keywords, without .md extension.',
          },
          newTags: {
            type: 'ARRAY',
            items: { type: 'STRING' },
            description: 'Any newly created tags not present in the existing tag pool. Empty array if none.',
          },
          heroImagePrompt: {
            type: 'STRING',
            description: 'Detailed English prompt for generating the 16:9 hero cover image.',
          },
          inlineImages: {
            type: 'ARRAY',
            description: 'Sequential 16:9 inline images embedded in the article body.',
            items: {
              type: 'OBJECT',
              properties: {
                index: {
                  type: 'INTEGER',
                  description: 'Sequential 1-based image number (1, 2, 3...).',
                },
                prompt: {
                  type: 'STRING',
                  description: 'Detailed English prompt for generating this 16:9 inline image.',
                },
              },
              required: ['index', 'prompt'],
            },
          },
          markdownContent: {
            type: 'STRING',
            description: 'Complete clean Markdown file starting with YAML frontmatter and ~1500-word body, using {{SLUG}} placeholder in .jpg image paths.',
          },
        },
        required: ['slug', 'newTags', 'heroImagePrompt', 'inlineImages', 'markdownContent'],
      },
    },
  });

  console.log(`文章生成成功，使用模型: ${usedModel}`);

  const result = parseJsonResponse(rawText);

  // 4. 确定最终 slug 并替换 Markdown 中的图片路径占位符
  const slug = (target.slug ? sanitizeSlug(target.slug) : sanitizeSlug(result.slug)) || `post-${today}`;
  const finalMarkdown = result.markdownContent
    .replace(/^```markdown\n?/i, '')
    .replace(/^```\n?/i, '')
    .replace(/\n?```$/i, '')
    .replaceAll('{{SLUG}}', slug)
    .trim();

  console.log(`已生成关键词文件名: ${slug}.md`);

  // 5. 创建临时占位图（确保文件名称已就位，方便你后续直接用同名文件覆盖）
  fs.mkdirSync(IMAGE_DIR, { recursive: true });
  fs.mkdirSync(BLOG_DIR, { recursive: true });

  const heroFileName = `${slug}-hero.jpg`;
  createPlaceholderImage(path.join(IMAGE_DIR, heroFileName));

  const inlineImages = Array.isArray(result.inlineImages) ? result.inlineImages : [];
  for (const img of inlineImages) {
    const inlineFileName = `${slug}-${img.index}.jpg`;
    createPlaceholderImage(path.join(IMAGE_DIR, inlineFileName));
  }

  // 6. 保存 Markdown 博文文件
  const fullMdPath = path.join(BLOG_DIR, `${slug}.md`);
  fs.writeFileSync(fullMdPath, `${finalMarkdown}\n`, 'utf-8');

  // 7. 将本次生图提示词与对应文件名写入 scripts/image-prompts.md 最顶部（方便复制）
  const promptBlock = [
    `## ${today} | ${target.title}`,
    `- **博文文件**: \`${fullMdPath}\``,
    `- **图片存放目录**: \`${IMAGE_DIR}/\``,
    `- **生成模型**: \`${usedModel}\``,
    '',
    `### 1. 封面图文件名: \`${heroFileName}\` (16:9)`,
    '```text',
    result.heroImagePrompt.trim(),
    '```',
    '',
    ...inlineImages.flatMap((img) => [
      `### ${img.index + 1}. 正文配图 ${img.index} 文件名: \`${slug}-${img.index}.jpg\` (16:9)`,
      '```text',
      img.prompt.trim(),
      '```',
      '',
    ]),
    '---',
    '',
  ].join('\n');

  const existingPrompts = fs.existsSync(PROMPTS_LOG_FILE) ? fs.readFileSync(PROMPTS_LOG_FILE, 'utf-8') : '';
  fs.writeFileSync(PROMPTS_LOG_FILE, `${promptBlock}${existingPrompts}`, 'utf-8');

  // 8. 如有新增标签，自动更新标签池文件 scripts/tags-pool.json
  if (Array.isArray(result.newTags) && result.newTags.length > 0) {
    const cleanedNewTags = result.newTags
      .map((t) => sanitizeSlug(t))
      .filter((t) => t && !tagsPool.includes(t));

    if (cleanedNewTags.length > 0) {
      const updatedPool = [...tagsPool, ...cleanedNewTags].sort();
      fs.writeFileSync(TAGS_POOL_FILE, JSON.stringify(updatedPool, null, 2), 'utf-8');
      console.log(`标签池已新增并更新: ${cleanedNewTags.join(', ')}`);
    }
  }

  // 9. 将生成的 slug 和发布状态回写进 titles.json，并追加记录 URL
  target.slug = slug;
  target.published = true;
  fs.writeFileSync(TITLES_FILE, JSON.stringify(titles, null, 2), 'utf-8');

  const generatedUrl = `${SITE_URL}/${POST_URL_PREFIX}/${slug}/`;
  if (!fs.existsSync(URL_LOG_FILE)) {
    fs.writeFileSync(URL_LOG_FILE, '日期,标题,Slug,URL\n', 'utf-8');
  }
  const safeTitle = target.title.replaceAll('"', '""');
  fs.appendFileSync(URL_LOG_FILE, `${today},"${safeTitle}",${slug},${generatedUrl}\n`, 'utf-8');

  console.log(
    `全部完成！博文已生成，共 ${1 + inlineImages.length} 组生图提示词已保存至 ${PROMPTS_LOG_FILE}，URL 已记录: ${generatedUrl}`
  );
}

run().catch((err) => {
  console.error('自动化执行出错:', err);
  process.exit(1);
});