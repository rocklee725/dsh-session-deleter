/**
 * 生成符合 DeepSeek Harness 官方 format: 1 规范的插件市场索引 index.json
 * 用法：node scripts/update-market-index.mjs <40位完整CommitSHA>
 */

import { execSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as nodePath from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = nodePath.dirname(fileURLToPath(import.meta.url));
const repoRoot = nodePath.resolve(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(nodePath.join(repoRoot, 'package.json'), 'utf8'));

const rawCommit = (
  process.argv[2] ||
  execSync('git rev-parse HEAD', { cwd: repoRoot, encoding: 'utf8' })
)
  .trim()
  .toLowerCase();

if (!/^[0-9a-f]{40}$/.test(rawCommit)) {
  throw new Error(`无效的 40 位提交 SHA: ${rawCommit}`);
}

const iconSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" fill="none">
  <rect width="64" height="64" rx="16" fill="#131418"/>
  <rect x="4" y="4" width="56" height="56" rx="13" stroke="rgba(255,255,255,0.12)" stroke-width="1.5"/>
  <path d="M18 22h28" stroke="#ef4444" stroke-width="3.5" stroke-linecap="round"/>
  <path d="M25 22v-4h14v4" stroke="#ef4444" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>
  <path d="M22 22l2 24h16l2-24" stroke="#f3f4f6" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>
  <path d="M29 30v10M35 30v10" stroke="#9ca3af" stroke-width="2.5" stroke-linecap="round"/>
</svg>`;

const iconDataUrl = `data:image/svg+xml;base64,${Buffer.from(iconSvg, 'utf8').toString('base64')}`;

const indexDoc = {
  format: 1,
  title: {
    en: 'DSH Session Deleter Index',
    zh: 'DSH 会话删除助手插件源',
  },
  description: {
    en: 'Standalone DeepSeek Harness plugin for permanent session deletion from context menus and bulk archived cleanup.',
    zh: '独立 DSH 插件：为会话右键菜单增加「彻底删除会话」，并提供已归档会话一键清空工作台。',
  },
  metadata: {
    categories: {
      utilities: {
        title: { en: 'Utilities', zh: '实用工具' },
      },
    },
    labels: {
      'session-cleanup': {
        title: { en: 'Session Cleanup', zh: '会话清理' },
      },
    },
  },
  plugins: [
    {
      name: pkg.name,
      title: {
        en: 'Session Deleter',
        zh: '会话删除助手',
      },
      description: {
        en: 'Adds a permanent Delete Session action to native session context menus with confirmation, plus a sidebar cleanup workbench for bulk deleting archived sessions.',
        zh: '给左侧栏会话右键/「...」菜单加上红色「彻底删除会话」（带二次确认、自动停任务并实时移除），附带「会话清理」工作台支持一键清空全部已归档会话。',
      },
      icon: iconDataUrl,
      author: 'rocklee725',
      homepage: 'https://github.com/rocklee725/dsh-session-deleter',
      repository: {
        url: 'https://github.com/rocklee725/dsh-session-deleter',
      },
      metadata: {
        category: 'utilities',
        labels: ['session-cleanup'],
      },
      versions: [
        {
          version: pkg.version,
          publishTimestamp: Math.floor(Date.now() / 1000),
          source: {
            type: 'git',
            url: 'https://github.com/rocklee725/dsh-session-deleter',
            commit: rawCommit,
          },
          engines: {
            dsh: pkg.engines?.dsh ?? '>=0.2.1-rc.1',
          },
        },
      ],
    },
  ],
};

const outPath = nodePath.join(repoRoot, 'index.json');
fs.writeFileSync(outPath, `${JSON.stringify(indexDoc, null, 2)}\n`, 'utf8');
console.log(`Updated index.json -> v${pkg.version} @ ${rawCommit}`);
