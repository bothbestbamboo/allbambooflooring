import fs from 'node:fs';
import path from 'node:path';

// ================= 配置区 =================
const ROOT_DIR = process.cwd();
const CONTENT_DIR = path.join(ROOT_DIR, 'src', 'content', 'posts');
const LINK_MAP_PATH = path.join(ROOT_DIR, 'scripts', 'link-map.json');
const REPORT_PATH = path.join(ROOT_DIR, 'scripts', 'link-preview-md.md');

const SITE_ORIGIN = 'https://www.allbambooflooring.com';
const MAX_NEW_LINKS_PER_FILE = 3;      // 单篇最多新增 3 条内链
const MAX_TOTAL_LINKS_PER_FILE = 3;    // 单篇总内链上限（保证二次运行幂等）
const MAX_TIER2_HUB_LINKS = 1;         // Tier 2 分类/标签聚合页最多 1 条，优先推 Tier 1 支柱文章
const MAX_NEW_LINKS_PER_LINE = 1;      // 每段最多插 1 条，避免扎堆
const SKIP_FIRST_PARAGRAPH = true;     // 跳过正文首段导语，保持开头简洁

const APPLY_MODE = process.argv.includes('--apply');
// =========================================

function escapeRegexWithHyphenFlex(str) {
  return str
    .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    .replace(/[-‐‑–—]/g, '[-‐‑–—]');
}

// 规范化 URL 用于防重与防自链（实际写入时仍使用 rule.url 原样保留末尾斜杠）
function normalizeUrl(url) {
  return (
    url
      .trim()
      .replace(/^https?:\/\/(www\.)?allbambooflooring\.com/i, '')
      .replace(/\/+$/, '')
      .toLowerCase() || '/'
  );
}

function extractExistingLinks(markdownBody) {
  const targets = new Set();
  let totalInternal = 0;
  let hubLinks = 0;

  const mdLinkRegex = /(?<!!)\[[^\]]+\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
  const htmlLinkRegex = /<a\s+[^>]*href=["']([^"']+)["'][^>]*>/gi;

  const record = (rawHref) => {
    const isInternal =
      rawHref.startsWith('/') || rawHref.toLowerCase().startsWith(SITE_ORIGIN);
    if (!isInternal) return;
    const norm = normalizeUrl(rawHref);
    targets.add(norm);
    totalInternal++;
    if (norm.startsWith('/archive/')) hubLinks++;
  };

  let m;
  while ((m = mdLinkRegex.exec(markdownBody)) !== null) record(m[1]);
  while ((m = htmlLinkRegex.exec(markdownBody)) !== null) record(m[1]);

  return { targets, totalInternal, hubLinks };
}

function maskProtectedSpans(line) {
  const masks = [];
  const maskPattern =
    /<a\b[^>]*>[\s\S]*?<\/a>|!\[[^\]]*\]\([^)]+\)|\[[^\]]+\]\([^)]+\)|`[^`]+`|<[^>]+>|https?:\/\/[^\s)]+/gi;

  const masked = line.replace(maskPattern, (match) => {
    const token = `@@MASK_${masks.length}@@`;
    masks.push(match);
    return token;
  });

  return { masked, masks };
}

function unmaskSpans(line, masks) {
  return line.replace(/@@MASK_(\d+)@@/g, (_, idx) => masks[Number(idx)]);
}

function loadLinkRules() {
  if (!fs.existsSync(LINK_MAP_PATH)) {
    throw new Error(`找不到映射表: ${LINK_MAP_PATH}`);
  }
  const raw = JSON.parse(fs.readFileSync(LINK_MAP_PATH, 'utf8'));

  const rules = [];
  for (const item of raw) {
    const normUrl = normalizeUrl(item.url);
    const priority = item.priority ?? 50;
    const tier = item.tier ?? 2;
    for (const kw of item.keywords || []) {
      const cleanKw = kw.trim();
      if (!cleanKw) continue;
      rules.push({
        url: item.url.trim(),
        normUrl,
        priority,
        tier,
        keyword: cleanKw,
        regex: new RegExp(
          `(?<![a-zA-Z0-9-])${escapeRegexWithHyphenFlex(cleanKw)}(?![a-zA-Z0-9-])`,
          'i'
        ),
      });
    }
  }

  // 优先级降序 -> 同优先级长词优先
  rules.sort((a, b) => {
    if (b.priority !== a.priority) return b.priority - a.priority;
    return b.keyword.length - a.keyword.length;
  });

  return rules;
}

function collectMarkdownFiles(dir) {
  const results = [];
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectMarkdownFiles(full));
    } else if (entry.isFile() && /\.(md|mdx|markdown)$/i.test(entry.name)) {
      results.push(full);
    }
  }
  return results.sort();
}

function processMarkdownFile(filePath, rules) {
  const raw = fs.readFileSync(filePath, 'utf8');
  const bom = raw.startsWith('\uFEFF') ? '\uFEFF' : '';
  const content = bom ? raw.slice(1) : raw;
  const eol = content.includes('\r\n') ? '\r\n' : '\n';

    const fmMatch = content.match(/^---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/);
  if (!fmMatch) {
    return {
      skipped: true,
      noFrontmatter: true,
      reason: '未检测到标准 Frontmatter，安全跳过',
      additions: [],
    };
  }

  const frontmatter = fmMatch ? fmMatch[0] : '';
  const body = fmMatch ? content.slice(frontmatter.length) : content;

  // 跳过草稿
  if (/^draft:\s*true\b/im.test(frontmatter)) {
    return { skipped: true, reason: 'draft 草稿跳过', additions: [] };
  }

  const relSlug = path
    .relative(CONTENT_DIR, filePath)
    .replace(/\\/g, '/')
    .replace(/\.(md|mdx|markdown)$/i, '');
  const selfUrlNorm = normalizeUrl(`/posts/${relSlug}/`);

  const { targets: existingTargets, totalInternal, hubLinks } =
    extractExistingLinks(body);

  const allowedNewLinks = Math.min(
    MAX_NEW_LINKS_PER_FILE,
    Math.max(0, MAX_TOTAL_LINKS_PER_FILE - totalInternal)
  );
  if (allowedNewLinks <= 0) {
    return { skipped: false, changed: false, additions: [] };
  }

  const lines = body.split(/\r?\n/);
  const additions = [];
  let inCodeFence = false;
  let newLinksAdded = 0;
  let tier2Added = hubLinks;
  let skippedFirstParagraph = !SKIP_FIRST_PARAGRAPH;

  const newLines = lines.map((line, lineIdx) => {
    const trimmed = line.trim();

    if (trimmed.startsWith('```') || trimmed.startsWith('~~~')) {
      inCodeFence = !inCodeFence;
      return line;
    }
    if (inCodeFence || newLinksAdded >= allowedNewLinks) return line;

    // 跳过空行、标题、表格、纯图片、引用、分割线、HTML行
    if (
      !trimmed ||
      /^#{1,6}\s/.test(trimmed) ||
      trimmed.startsWith('|') ||
      trimmed.startsWith('![') ||
      trimmed.startsWith('>') ||
      /^(-{3,}|\*{3,}|_{3,})$/.test(trimmed) ||
      /^<[a-zA-Z!/]/.test(trimmed)
    ) {
      return line;
    }

    // 跳过正文首段导语，保持结论前置段落干净
    if (!skippedFirstParagraph) {
      skippedFirstParagraph = true;
      return line;
    }

    let { masked, masks } = maskProtectedSpans(line);
    let addedInThisLine = 0;

    for (const rule of rules) {
      if (newLinksAdded >= allowedNewLinks) break;
      if (addedInThisLine >= MAX_NEW_LINKS_PER_LINE) break;

      if (rule.normUrl === selfUrlNorm) continue;
      if (existingTargets.has(rule.normUrl)) continue;
      if (rule.tier === 2 && tier2Added >= MAX_TIER2_HUB_LINKS) continue;

      const match = rule.regex.exec(masked);
      if (!match) continue;

      const matchedText = match[0];
      const replacement = `[${matchedText}](${rule.url})`;
      const token = `@@MASK_${masks.length}@@`;
      masks.push(replacement);

      masked =
        masked.slice(0, match.index) +
        token +
        masked.slice(match.index + matchedText.length);

      existingTargets.add(rule.normUrl);
      newLinksAdded++;
      addedInThisLine++;
      if (rule.tier === 2) tier2Added++;

      const previewStart = Math.max(0, match.index - 35);
      const previewEnd = Math.min(masked.length, match.index + token.length + 35);
      const snippet = unmaskSpans(masked.slice(previewStart, previewEnd), masks);

      additions.push({
        lineNumber: lineIdx + 1,
        tier: rule.tier,
        anchor: matchedText,
        url: rule.url,
        snippet: `...${snippet}...`,
      });
    }

    return addedInThisLine > 0 ? unmaskSpans(masked, masks) : line;
  });

  if (additions.length === 0) {
    return { skipped: false, changed: false, noFrontmatter: !fmMatch, additions: [] };
  }

  if (APPLY_MODE) {
    fs.writeFileSync(filePath, bom + frontmatter + newLines.join(eol), 'utf8');
  }

  return {
    skipped: false,
    changed: true,
    noFrontmatter: !fmMatch,
    existingInternalCount: totalInternal,
    additions,
  };
}

function main() {
  if (!fs.existsSync(CONTENT_DIR)) {
    console.error(`找不到文章目录: ${CONTENT_DIR}`);
    process.exit(1);
  }

  const rules = loadLinkRules();
  const files = collectMarkdownFiles(CONTENT_DIR);

  const report = [
    `# AllBambooFlooring 文章内链批量补全${APPLY_MODE ? '执行报告' : '预览报告（未修改文件）'}`,
    ``,
    `- 生成时间: ${new Date().toLocaleString()}`,
    `- 扫描目录: \`${CONTENT_DIR}\``,
    `- 扫描文件总数: ${files.length}`,
    ``,
  ];

  let modifiedFiles = 0;
  let skippedFiles = 0;
  let totalLinksAdded = 0;
  const fmWarnings = [];

  for (const fullPath of files) {
    const relName = path.relative(CONTENT_DIR, fullPath).replace(/\\/g, '/');
    const res = processMarkdownFile(fullPath, rules);
    if (res.noFrontmatter) {
      fmWarnings.push(relName);
    }
    if (res.skipped) {
      skippedFiles++;
      continue;
    }
    
    if (res.changed) {
      modifiedFiles++;
      totalLinksAdded += res.additions.length;
      report.push(`## ${relName}（原有 ${res.existingInternalCount} 条，新增 ${res.additions.length} 条）`);
      for (const add of res.additions) {
        report.push(`- 正文第 ${add.lineNumber} 行 [Tier ${add.tier}]：\`[${add.anchor}](${add.url})\``);
        report.push(`  > ${add.snippet}`);
      }
      report.push('');
    }
  }

  if (fmWarnings.length > 0) {
    report.push(`## 提示：未检测到标准 Frontmatter 的文件`, ``);
    for (const f of fmWarnings) {
      report.push(`- \`${f}\`（请人工检查文件头格式）`);
    }
    report.push('');
  }

  report.splice(
    5,
    0,
    `- 自动跳过（草稿）: **${skippedFiles}** 篇`,
    `- 命中补链文件数: **${modifiedFiles}** 篇`,
    `- 新增内链总数: **${totalLinksAdded}** 条`
  );

  fs.writeFileSync(REPORT_PATH, report.join('\n'), 'utf8');

  console.log('========================================');
  console.log(APPLY_MODE ? '✅ allbambooflooring 已执行真实写入 (--apply)' : '👀 allbambooflooring 预览完成（未修改任何文件）');
  console.log(`扫描: ${files.length} 篇 | 跳过: ${skippedFiles} 篇 | 命中: ${modifiedFiles} 篇 | 新增内链: ${totalLinksAdded} 条`);
  if (fmWarnings.length > 0) {
    console.log(`⚠ 未检测到标准 Frontmatter: ${fmWarnings.join(', ')}`);
  }
  console.log(`预览报告: ${REPORT_PATH}`);
  if (!APPLY_MODE) {
    console.log('确认无误后执行: node scripts/auto-internal-links-md.mjs --apply');
  }
  console.log('========================================');
}

main();
