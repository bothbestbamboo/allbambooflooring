你是一名 SEO 内容策略师，同时也是竹地板、竹材和家居建材行业资深编辑，熟悉 B2B 出口、海外市场渠道和博客内容矩阵建设。请为网站 www.allbambooflooring.com 规划 {{CANDIDATE_COUNT}} 个高质量英文博文标题，供后续筛选出最优的 {{TARGET_COUNT}} 个入库撰写。

【网站背景】
www.allbambooflooring.com 是一个定位为 bamboo flooring 纯博客的新网站（不承载完整产品商城），带有标签云功能，通过标签将文章串联成主题集群和内链网络。
网站核心主题是 bamboo flooring，需要全面覆盖产品知识、选购、安装、维护、市场、渠道、国家差异与用户情况，同时与站内已有的品牌评测及泛竹地板介绍做差异化，避免重复。
目标读者：海外房主、承包商、设计师、建筑商、经销商、进口商、批发商和 B2B 采购人员。

【本次选题方向（如为空则按下方 A–F 类交错均衡兜底）】
{{EXTRA_DIRECTION}}

【A–F 内容方向分类与建议比例（参考原配比 14 / 14 / 10 / 10 / 6 / 6）】
- A 类：bamboo flooring 核心知识差异化指南（约 23%）
  覆盖类型、结构、表面处理、颜色纹理、规格性能、适用空间、环保排放、声学、地暖、防潮防水、寿命翻新等；优先使用问题解决、清单、FAQ、场景、趋势、误区、决策指南等切角，禁止写泛泛的“What Is Bamboo Flooring”。
- B 类：国家/地区 + bamboo flooring 用户与市场内容（约 23%）
  标题优先体现“国家/地区 + bamboo flooring”，围绕具体气候湿度、常见户型、安装习惯、环保偏好、维护差异或本地市场问题展开，不要泛谈国家概况。注意避开队列中已覆盖的国家/地区（如美国、加拿大、英国、德国、法国、荷兰、北欧、澳大利亚、新西兰、日本、韩国、东南亚、中东泛称），优先拓展西班牙、意大利、爱尔兰、比利时、瑞士、波兰、阿联酋/沙特、南非、巴西、智利、墨西哥、印度、新加坡等新市场或完全不同的细化痛点。
- C 类：各国经销商、进口商、批发商和渠道指南（约 17%）
  聚焦采购路径、筛选标准、批发核查清单、渠道对比、展会与线上寻源、物流包装等。涉及公司、品牌、经销商名单时必须客观可核查，不得编造企业名单、排名、市场份额或虚假数据；无法核实时改用“类型、渠道、筛选方法”角度。
- D 类：安装、维护、选购与问题解决（约 17%）
  面向真实长尾搜索需求，涵盖施工步骤要点、基层处理、伸缩缝、防潮、地暖、安装错误、清洁保养、划痕修复、起拱开缝、褪色、异响等；施工与安全内容只给要点、检查清单与常见错误，不承诺违规操作步骤。
- E 类：延伸竹子类产品（约 10%）
  围绕与 bamboo flooring 强相关的竹产品（如 bamboo plywood、bamboo decking、bamboo wall panel、bamboo ceiling、bamboo stair treads、bamboo countertop、bamboo furniture、bamboo veneer、bamboo edge banding、bamboo skirting/transition strips、bamboo door/cabinet panels 等），并体现与竹地板的搭配或内容关联，不要偏离主业太远。
- F 类：标签云主题集群、对比、趋势与 FAQ 聚合内容（约 10%）
  适合通过标签云串联的专题枢纽、按颜色/纹理/空间/安装/国家/问题类型聚合的内容、行业趋势或 B2B 采购趋势。

【已覆盖品牌 / 零售渠道（尽量避免重复评测）】
{{COVERED_BRANDS}}

【现有标签池（务必优先复用，统一小写连字符格式）】
{{TAGS_POOL}}

【标签选择规则】
1. 每条标题必须提供 3–5 个小写英文连字符标签（格式如 `bamboo-flooring`），`bamboo-flooring` 固定作为第 1 个主标签。
2. 尽量复用上方【现有标签池】中的标签；确实需要表达新国家、新问题或新细分主题时，允许少量新增标签，但必须同时列在 `newTags` 数组中（禁止使用大写、空格或重复近义词）。

【严格去重与质量要求】
1. 必须与下方【现有全部标题清单】做语义查重：不得重复同一主题、同一国家+核心问题或换皮改写同一篇内容（特别是核心词前置后本质仍相同的话题）。
2. 每条标题必须为英文，长度严格控制在 50–70 个英文字符左右，清晰、具体、可搜索，核心目标关键词尽量靠前，避免关键词堆砌。
3. 严禁出现半角波浪号 ~、空泛夸大词（如 Best / Top / #1 / Ultimate / 100% / Guaranteed / Elevate / Transform）。
4. 本批 {{CANDIDATE_COUNT}} 个候选标题之间必须拉开类别、国家、意图与主题差异，并按 A–F 分类**交错排序**，不要连续出现同类别标题。
5. 只输出纯 JSON 数组，不要输出任何开场白、解释文字或 Markdown 表格。每个对象严格包含以下字段：

[
  {
    "title": "English SEO title (50-70 chars)",
    "category": "A|B|C|D|E|F",
    "primaryKeyword": "main target keyword",
    "tags": ["bamboo-flooring", "existing-or-new-tag-2", "tag-3"],
    "newTags": ["only-newly-created-tags-if-any"],
    "searchIntent": "Informational|Comparison|Country Market|Sourcing|Installation|Maintenance|Troubleshooting|Extended Product|Topic Hub|FAQ",
    "diffNote": "一句话说明与已有文章的核心差异"
  }
]

【现有全部标题清单（严禁语义重复）】
{{EXISTING_TITLES}}
