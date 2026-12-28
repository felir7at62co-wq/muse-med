/** Resolve just the published selection method through the console's company knowledge index. */
import {createHash} from 'node:crypto';
import {allowKnowledgeRead} from './api.mjs';
import {listGraders, pageHeldFor} from './exams.mjs';
import {reject} from './fanqie-catalog-rules.mjs';
import {docId} from './knowledge-pages.mjs';
import {recordKnowledgeRead} from './knowledge.mjs';

const skill = 'fanqie-ip-selection';
const source = 'company';
const path = '选剧与市场/fanqie-ip-selection.md';
const viewer = {scope: {role: 'member', id: 'audience:company', all: false, sees: new Set()}, org: null, fresh: true};
const sensitive = /private-local|file:\/\/|(?:\/(?:Users|home|root|var|srv|tmp|private|opt|etc)\/)|[a-z]:\\|(?:cookie|authorization|password|session|secret|token|api[_-]?key|私钥|口令|密钥|密码)\s*[:=：]|bearer\s+|\bsk-[a-z0-9_-]{8,}|-----BEGIN [^-]*PRIVATE KEY-----/iu;

function unavailable() {
  reject('selection_guide_unavailable', '当前无法读取公司版番茄选材方法。', 404);
}

// Keep the same company-only audience for owners and employees, including the index's copy protection.
function currentGuide(ctx) {
  const index = ctx.knowledgePages;
  if (!index) return null;
  const company = new Set(index.sources().filter(item => item.default === 'company').map(item => item.id));
  if (!company.has(source)) return null;
  const matches = index.pages(viewer).filter(item => company.has(item.source) && item.skill === skill);
  if (matches.length !== 1 || matches[0].id !== docId(source, path)) return null;
  const page = index.page(viewer, source, path);
  const states = index.status();
  if (![...company].every(id => states.some(item => item.id === id && item.error === null)) ||
      !page || page.id !== matches[0].id || page.source !== source || page.path !== path ||
      page.skill !== skill || page.privacy !== 'company' || page.refused || page.peopleDefault ||
      page.departments.length || page.copies.length || page.sha256 !== matches[0].sha256 ||
      !/^[0-9a-f]{64}$/.test(page.sha256) || !page.title?.trim() || !page.summary?.trim() ||
      !page.body?.trim() || page.body !== matches[0].body || sensitive.test(page.title + '\n' + page.body) ||
      !/^\d{4}-\d{2}-\d{2}$/.test(page.updated) ||
      new Date(page.updated).toISOString().slice(0, 10) !== page.updated) return null;
  return page;
}

/**
 * Read the live guide for a verified company member. No caller-selected path, release or fallback.
 * @param {object} ctx Fresh server identity and connection label after the gateway's account check.
 * @returns {object} Method text with the original document revision and the digest of the returned body.
 */
export function readSelectionGuide(ctx) {
  if (listGraders(ctx.state).some(row => row.bot === ctx.bot)) reject('forbidden', '当前连接不可用。', 403);
  if (!allowKnowledgeRead({now: () => ctx.now}, ctx.me.id, ctx.bot)) reject('rate_limited', '请求受限。', 429);
  let page;
  try {
    page = currentGuide(ctx);
  } catch {
    // A missing mount or invalid release must never expose a filesystem error or a stale revision.
    unavailable();
  }
  if (!page) unavailable();
  const held = pageHeldFor(ctx)(page) !== null;
  recordKnowledgeRead(ctx, {page: page.id, via: 'muse', version: page.sha256, outcome: held ? 'held' : 'ok'});
  if (held) unavailable();
  return {
    title: page.title, skill, sha256: page.sha256,
    bodySha256: createHash('sha256').update(page.body).digest('hex'),
    body: page.body, updated: page.updated, source: '公司知识库',
  };
}
