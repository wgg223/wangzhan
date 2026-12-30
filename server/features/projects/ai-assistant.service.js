/**
 * 项目独立 AI 助手服务
 * 每个项目可在设置中独立选择站点模型或填写专属 OpenAI 兼容端点与加密 API Key。
 * 当未配置 Key 或外部接口不可达时自动回退至高质量结构化规则引擎，保证可用性与可测性。
 */
const axios = require('axios');
const { queryAll, queryOne, saveDatabase } = require('../../core/db/database');
const { encrypt, decryptStrict } = require('../../core/infra/crypto-secure');
const { parseFloatSafe } = require('../../core/http/request-primitives');
const { assertSafeUrl } = require('../../core/utils/safe-fetch');

function parseAiConfig(project) {
  if (!project || !project.ai_config_json) return {};
  try {
    const obj = JSON.parse(project.ai_config_json);
    return obj && typeof obj === 'object' ? obj : {};
  } catch (e) {
    return {};
  }
}

function getSanitizedAiConfig(project) {
  const cfg = parseAiConfig(project);
  return {
    mode: cfg.mode === 'custom' ? 'custom' : 'site_model',
    siteModelId: cfg.siteModelId || '',
    apiBase: cfg.apiBase || '',
    model: cfg.model || '',
    temperature: cfg.temperature != null ? cfg.temperature : 0.4,
    hasKey: Boolean(cfg.apiKeyEnc)
  };
}

function saveProjectAiConfig(db, projectId, payload = {}) {
  const proj = queryOne(db, 'SELECT id, ai_config_json FROM pm_projects WHERE id = ?', [projectId]);
  if (!proj) throw Object.assign(new Error('项目不存在'), { status: 404 });
  const prev = parseAiConfig(proj);

  const mode = payload.mode === 'custom' ? 'custom' : 'site_model';
  const apiBase = String(payload.apiBase || '').trim().replace(/\/+$/, '').slice(0, 300);
  if (mode === 'custom' && apiBase && !/^https?:\/\//i.test(apiBase)) {
    throw Object.assign(new Error('AI 接口地址必须以 http:// 或 https:// 开头'), { status: 400 });
  }

  let apiKeyEnc = prev.apiKeyEnc || '';
  if (payload.clearKey) {
    apiKeyEnc = '';
  } else if (typeof payload.apiKey === 'string' && payload.apiKey.trim()) {
    apiKeyEnc = encrypt(payload.apiKey.trim());
  }

  const next = {
    mode,
    siteModelId: String(payload.siteModelId || '').trim().slice(0, 100),
    apiBase,
    model: String(payload.model || '').trim().slice(0, 120),
    temperature: parseFloatSafe(payload.temperature, 0.4, 0, 2),
    apiKeyEnc
  };

  db.run('UPDATE pm_projects SET ai_config_json = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
    [JSON.stringify(next), projectId]);
  saveDatabase();
  return getSanitizedAiConfig({ ai_config_json: JSON.stringify(next) });
}

function resolveRuntimeAiEndpoint(db, project) {
  const cfg = parseAiConfig(project);
  if (cfg.mode === 'custom' && cfg.apiBase && cfg.model && cfg.apiKeyEnc) {
    const key = decryptStrict(cfg.apiKeyEnc);
    if (key) {
      return { apiBase: cfg.apiBase, model: cfg.model, apiKey: key, temperature: cfg.temperature ?? 0.4, isSiteModel: false };
    }
  }
  // 仅允许选择全局站点模型（user_id IS NULL），禁止越权读取其他用户的私有模型 Key
  if (cfg.siteModelId) {
    const row = queryOne(
      db,
      'SELECT * FROM ai_models WHERE (id = ? OR model_key = ?) AND user_id IS NULL AND is_enabled = 1 LIMIT 1',
      [cfg.siteModelId, cfg.siteModelId]
    );
    if (row && row.api_endpoint && row.api_key) {
      const key = decryptStrict(row.api_key);
      if (key) {
        return { apiBase: String(row.api_endpoint).replace(/\/+$/, ''), model: row.model_key, apiKey: key, temperature: cfg.temperature ?? 0.4, isSiteModel: true };
      }
    }
  }
  return null;
}

async function callProjectLlm(db, project, systemPrompt, userPrompt) {
  const ep = resolveRuntimeAiEndpoint(db, project);
  if (!ep) return { ok: false, reason: 'unconfigured' };
  try {
    const url = ep.apiBase.endsWith('/chat/completions') ? ep.apiBase : `${ep.apiBase}/chat/completions`;
    if (!ep.isSiteModel && process.env.ALLOW_PRIVATE_AI_ENDPOINTS !== '1') {
      await assertSafeUrl(url);
    }
    const resp = await axios.post(
      url,
      {
        model: ep.model,
        temperature: ep.temperature,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt }
        ]
      },
      {
        timeout: 30000,
        maxRedirects: 0,
        headers: { Authorization: `Bearer ${ep.apiKey}`, 'Content-Type': 'application/json' }
      }
    );
    const content = resp.data?.choices?.[0]?.message?.content || '';
    if (!content) return { ok: false, reason: 'empty_response' };
    return { ok: true, content, model: ep.model };
  } catch (err) {
    return { ok: false, reason: err.message || 'llm_error' };
  }
}

function extractJsonBlock(text) {
  const m = String(text || '').match(/```(?:json)?\s*([\s\S]*?)```/i);
  const raw = m ? m[1] : String(text || '');
  try {
    return JSON.parse(raw.trim());
  } catch (e) {
    return null;
  }
}

function heuristicDecompose(requirement) {
  const lines = String(requirement || '')
    .split(/[\n；;。]+/)
    .map(s => s.replace(/^[\s\-*\d.、]+/, '').trim())
    .filter(s => s.length >= 2)
    .slice(0, 8);
  if (!lines.length) {
    return [
      { title: '需求梳理与方案设计', priority: 'P1', estimate_hours: 4, checklist: ['明确范围', '确认验收标准'] },
      { title: '核心功能开发实现', priority: 'P1', estimate_hours: 8, checklist: ['完成主逻辑', '自测边界条件'] },
      { title: '联调测试与上线验收', priority: 'P2', estimate_hours: 4, checklist: ['回归测试', '发布上线'] }
    ];
  }
  return lines.map((line, i) => ({
    title: line.slice(0, 60),
    priority: i === 0 ? 'P1' : 'P2',
    estimate_hours: 4,
    checklist: ['设计实现', '测试验收']
  }));
}

async function decomposeRequirement(db, project, requirement) {
  const text = String(requirement || '').trim().slice(0, 3000);
  if (!text) throw Object.assign(new Error('请输入需要拆解的需求描述'), { status: 400 });

  const llm = await callProjectLlm(
    db,
    project,
    '你是资深项目经理。请把需求拆解为 JSON 数组，每项包含 title, priority(P0/P1/P2/P3), estimate_hours(数字), checklist(字符串数组)。只返回 JSON。',
    text
  );
  if (llm.ok) {
    const parsed = extractJsonBlock(llm.content);
    if (Array.isArray(parsed) && parsed.length > 0) {
      return {
        source: 'llm',
        model: llm.model,
        tasks: parsed.slice(0, 12).map(it => ({
          title: String(it.title || '未命名任务').slice(0, 120),
          priority: ['P0', 'P1', 'P2', 'P3'].includes(it.priority) ? it.priority : 'P2',
          estimate_hours: parseFloatSafe(it.estimate_hours, 4, 0.5, 200),
          checklist: Array.isArray(it.checklist) ? it.checklist.slice(0, 8).map(c => ({ text: String(c).slice(0, 100), done: false })) : []
        }))
      };
    }
  }
  return {
    source: 'heuristic',
    fallbackReason: llm.ok ? 'invalid_json' : llm.reason,
    tasks: heuristicDecompose(text).map(t => ({
      ...t,
      checklist: t.checklist.map(c => ({ text: c, done: false }))
    }))
  };
}

function analyzeRisks(db, project) {
  const today = new Date().toISOString().slice(0, 10);
  const soon = new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10);
  const tasks = queryAll(
    db,
    `SELECT t.*, c.name AS col_name, c.category AS col_category
       FROM pm_tasks t JOIN pm_columns c ON c.id = t.column_id
      WHERE t.project_id = ?`,
    [project.id]
  );
  const openTasks = tasks.filter(t => !['done', 'cancelled'].includes(t.col_category));
  const assignees = queryAll(
    db,
    'SELECT ta.task_id FROM pm_task_assignees ta JOIN pm_tasks t ON t.id = ta.task_id WHERE t.project_id = ?',
    [project.id]
  );
  const assignedSet = new Set(assignees.map(a => a.task_id));
  const overdue = openTasks.filter(t => t.due_date && t.due_date < today);
  const dueSoon = openTasks.filter(t => t.due_date && t.due_date >= today && t.due_date <= soon);
  const unassignedHigh = openTasks.filter(t => ['P0', 'P1'].includes(t.priority) && !assignedSet.has(t.id));

  const cols = queryAll(db, 'SELECT * FROM pm_columns WHERE project_id = ? AND wip_limit > 0', [project.id]);
  const wipAlerts = cols.map(c => {
    const count = tasks.filter(t => t.column_id === c.id).length;
    return count > c.wip_limit ? { column: c.name, count, limit: c.wip_limit } : null;
  }).filter(Boolean);

  const items = [];
  if (overdue.length) items.push({ level: 'high', title: `存在 ${overdue.length} 个逾期未完成任务`, keys: overdue.map(t => t.issue_key) });
  if (wipAlerts.length) items.push({ level: 'high', title: `WIP 超限：${wipAlerts.map(w => `${w.column}(${w.count}/${w.limit})`).join('、')}`, keys: [] });
  if (unassignedHigh.length) items.push({ level: 'medium', title: `${unassignedHigh.length} 个 P0/P1 高优任务暂无负责人`, keys: unassignedHigh.map(t => t.issue_key) });
  if (dueSoon.length) items.push({ level: 'medium', title: `${dueSoon.length} 个任务将在 3 天内到期`, keys: dueSoon.map(t => t.issue_key) });
  if (!items.length) items.push({ level: 'low', title: '当前项目风险可控，无逾期或阻塞异常', keys: [] });

  return {
    score: Math.max(0, 100 - overdue.length * 18 - wipAlerts.length * 15 - unassignedHigh.length * 10 - dueSoon.length * 5),
    summary: `共扫描 ${openTasks.length} 个进行中任务，发现 ${items.filter(i => i.level !== 'low').length} 项需关注风险。`,
    risks: items
  };
}

function suggestSchedule(db, project) {
  const prioRank = { P0: 0, P1: 1, P2: 2, P3: 3 };
  const openTasks = queryAll(
    db,
    `SELECT t.*, c.category AS col_category
       FROM pm_tasks t JOIN pm_columns c ON c.id = t.column_id
      WHERE t.project_id = ? AND c.category NOT IN ('done','cancelled')`,
    [project.id]
  ).sort((a, b) => (prioRank[a.priority] ?? 2) - (prioRank[b.priority] ?? 2) || (a.id - b.id));

  let cursor = new Date();
  const plan = openTasks.map(t => {
    const hours = Math.max(1, Number(t.estimate_hours) || 4);
    const days = Math.max(1, Math.ceil(hours / 6));
    const start = cursor.toISOString().slice(0, 10);
    cursor = new Date(cursor.getTime() + days * 86400000);
    const due = cursor.toISOString().slice(0, 10);
    return { id: t.id, issue_key: t.issue_key, title: t.title, priority: t.priority, estimate_hours: hours, suggested_start: start, suggested_due: due };
  });
  return { count: plan.length, plan };
}

async function generateWeeklyReport(db, project, days = 7) {
  const since = new Date(Date.now() - Math.max(1, Math.min(90, days)) * 86400000).toISOString().replace('T', ' ').slice(0, 19);
  const doneTasks = queryAll(
    db,
    'SELECT issue_key, title, priority FROM pm_tasks WHERE project_id = ? AND completed_at >= ? ORDER BY completed_at DESC',
    [project.id, since]
  );
  const activeTasks = queryAll(
    db,
    `SELECT t.issue_key, t.title, t.priority, t.due_date, c.name AS col_name
       FROM pm_tasks t JOIN pm_columns c ON c.id = t.column_id
      WHERE t.project_id = ? AND c.category NOT IN ('done','cancelled')
      ORDER BY t.priority ASC LIMIT 20`,
    [project.id]
  );
  const risks = analyzeRisks(db, project);

  const rawFacts = [
    `# ${project.icon || '🚀'} ${project.name} 项目周报（近 ${days} 天）`,
    '',
    `## 一、已完成事项（${doneTasks.length}）`,
    ...(doneTasks.length ? doneTasks.map(t => `- **${t.issue_key}** [${t.priority}] ${t.title}`) : ['- 暂无新完成任务']),
    '',
    `## 二、推进中重点（${activeTasks.length}）`,
    ...(activeTasks.length ? activeTasks.map(t => `- **${t.issue_key}** [${t.priority}] ${t.title}（${t.col_name}${t.due_date ? ` · 截止 ${t.due_date}` : ''}）`) : ['- 暂无推进中任务']),
    '',
    `## 三、风险与健康度（评分：${risks.score}/100）`,
    ...risks.risks.map(r => `- [${r.level.toUpperCase()}] ${r.title}${r.keys.length ? `（${r.keys.join(', ')}）` : ''}`)
  ].join('\n');

  const llm = await callProjectLlm(
    db,
    project,
    '你是资深技术项目经理，请把以下项目事实润色为结构清晰、言简意赅的 Markdown 周报，不要编造不存在的任务。',
    rawFacts
  );
  return {
    source: llm.ok ? 'llm' : 'template',
    model: llm.ok ? llm.model : null,
    markdown: llm.ok ? llm.content : rawFacts
  };
}

module.exports = {
  getSanitizedAiConfig,
  saveProjectAiConfig,
  decomposeRequirement,
  analyzeRisks,
  suggestSchedule,
  generateWeeklyReport
};
