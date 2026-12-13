// Copyright 2026 jinghero. SPDX-License-Identifier: AGPL-3.0-or-later
import { t } from './i18n.js';
import { api, request } from './api.js';
import { h, showError } from './dom.js';
import { openDialog, toastError } from './ui.js';
import { S, instance } from './store.js';
import { quoted } from './format.js';
import { importGames } from './actions.js';

function hasSelectedAncestor(path, selected) {
  for (const parent of selected) {
    if (path.startsWith(parent + '/')) return true;
  }
  return false;
}

function readSelection(key) {
  try {
    const saved = JSON.parse(localStorage.getItem(key));
    if (Array.isArray(saved?.games) && saved.games.every(g =>
      typeof g?.package === 'string' && Array.isArray(g.data) && g.data.every(path => typeof path === 'string'))) return saved;
  } catch { /* Storage unavailable or malformed. */ }
  return null;
}

// Load one level at a time. Expanding a folder never selects it for import.
function fileTree(source, pkg, rel, selected, signal, checks, refresh) {
  const summary = h(rel ? 'summary' : 'div', { text: rel ? rel.split('/').pop() : t('选择 Android/data 资源…') });
  const tree = h(rel ? 'details' : 'div', { class: 'game-resource-tree' }, summary);
  const syncCheck = (path, input) => {
    const inherited = hasSelectedAncestor(path, selected);
    input.checked = inherited || selected.has(path);
    input.disabled = inherited;
  };
  let loaded = false;
  const status = h('div', { class: 'f-hint' });
  tree.append(status);
  const load = async () => {
    if (loaded) return;
    status.textContent = t('正在读取…');
    loaded = true;
    try {
      const rows = await request('POST', '/api/game-sources/browse', { ...source, package: pkg, path: rel }, { signal });
      if (signal.aborted) return;
      status.textContent = rows.length ? '' : t('目录为空');
      for (const item of rows) {
        const path = rel ? rel + '/' + item.name : item.name;
        const input = h('input', { type: 'checkbox', 'aria-label': path });
        const branch = item.directory ? fileTree(source, pkg, path, selected, signal, checks, refresh) : null;
        checks.set(path, input);
        syncCheck(path, input);
        input.onchange = () => {
          if (input.checked) selected.add(path); else selected.delete(path);
          refresh();
          if (branch) {
            for (const [child, check] of checks) {
              if (child.startsWith(path + '/')) syncCheck(child, check);
            }
          }
        };
        tree.append(branch ? h('div', { class: 'game-resource-folder' }, input, branch.tree)
          : h('div', null, h('label', null, input, ' ', item.name)));
      }
    } catch (e) {
      if (signal.aborted) return;
      toastError(e);
      loaded = false;
      status.replaceChildren(h('button', { type: 'button', class: 'btn btn-secondary btn-sm', text: t('重试'), onclick: load }));
    }
  };
  if (rel) tree.ontoggle = () => tree.open && load();
  return { tree, load };
}

export async function openGameImport(i) {
  let players;
  try { players = await api.get('/api/game-sources'); } catch (e) { toastError(e); return; }
  const key = JSON.stringify(['game-import', S.list?.root, i]);
  const saved = readSelection(key);
  const previous = saved ? players.findIndex(p => !p.error_code && p.index >= 0 &&
    p.kind === saved.player && p.index === saved.source && p.installation === saved.installation) : -1;
  const source = h('select', { class: 'select', 'aria-label': t('源模拟器实例') },
    h('option', { value: '', text: t('选择源模拟器实例') }),
    players.map((p, i) => {
      const label = p.edition || (p.kind === 'mumu' ? 'MuMu' : t('雷电'));
      return h('option', { value: String(i), disabled: !!p.error_code, text: p.index < 0 ? label + ' · ' + p.error : label + ' ' + p.index + ' · ' + p.name });
    }));
  const origin = () => {
    const { kind, index, installation } = players[Number(source.value)];
    return { player: kind, source: index, installation };
  };
  const overwrite = h('input', { type: 'checkbox' });
  const list = h('div');
  const error = h('div', { class: 'form-error', hidden: true });
  const ok = h('button', { class: 'btn btn-primary', type: 'submit', disabled: true, text: t('导入') });
  let controller, games = [];
  const ctl = openDialog({
    title: t('导入游戏到{who}', { who: quoted(instance(i), i) }), form: true,
    body: h('div', { class: 'dlg-body game-import-body' }, source, h('p', { class: 'f-hint', text: t('选择源实例会按需启动它。勾选游戏会复制安装包和 OBB；Android/data 里勾选的文件夹会原样复制（游戏资源一般在 files 里，有的游戏存档也在这里）。登录状态和存在应用内部的存档、设置搬不过去，导入后要重新登录。导入期间请退出两边的游戏。') }),
      h('label', null, overwrite, ' ', t('覆盖导入（更新已安装的游戏并替换同名资源）')), list, error),
    actions: { ok },
    onSubmit() {
      const selected = games.filter(g => g.input.checked).map(g => {
        const paths = [...g.paths].sort();
        return { package: g.pkg, overwrite: overwrite.checked, data: paths.filter(p => !hasSelectedAncestor(p, paths)) };
      });
      if (!selected.length) return;
      const selectedSource = origin();
      try {
        const games = selected.map(({ package: pkg, data }) => ({ package: pkg, data }));
        localStorage.setItem(key, JSON.stringify({ ...selectedSource, games }));
      } catch { /* Storage unavailable. Import still works. */ }
      ctl.close(); importGames(i, selectedSource, selected);
    },
  });
  ctl.onClose.push(() => controller?.abort());
  if (!players.length) list.textContent = t('没有找到 MuMu 或雷电实例');
  source.onchange = async () => {
    controller?.abort();
    controller = new AbortController();
    const signal = controller.signal;
    games = []; ok.disabled = true; error.hidden = true; list.replaceChildren();
    if (!source.value) return;
    list.textContent = t('正在读取源实例的应用…');
    const selectedSource = origin();
    try {
      const packages = await request('POST', '/api/game-sources/browse', selectedSource, { signal });
      if (signal.aborted) return;
      list.replaceChildren();
      if (!packages.length) list.textContent = t('没有第三方应用');
      const remembered = Number(source.value) === previous ? saved.games : [];
      for (const pkg of packages) {
        const prior = remembered.find(g => g.package === pkg);
        const input = h('input', { type: 'checkbox', checked: !!prior });
        const paths = new Set(prior?.data);
        const checks = new Map();
        const clear = h('button', { type: 'button', class: 'btn btn-secondary btn-sm', text: t('清空资源选择') });
        const { tree, load } = fileTree(selectedSource, pkg, '', paths, signal, checks, refresh);
        function refresh() {
          tree.hidden = !input.checked;
          clear.hidden = !input.checked || !paths.size;
          tree.firstChild.textContent = [t('选择 Android/data 资源…'), ...paths].join(' ');
          ok.disabled = !games.some(g => g.input.checked);
        }
        clear.onclick = () => {
          paths.clear();
          for (const check of checks.values()) check.checked = check.disabled = false;
          refresh();
        };
        input.onchange = () => {
          refresh();
          if (input.checked) load();
        };
        games.push({ pkg, input, paths });
        input.onchange();
        list.append(h('div', null, h('label', null, input, ' ', pkg), tree, clear));
      }
    } catch (e) { if (!signal.aborted) { list.replaceChildren(); showError(error, e); } }
  };
  if (previous >= 0) {
    source.value = String(previous);
    // Browsing can start the emulator. Require a click if it is stopped.
    if (players[previous].running) await source.onchange();
    else list.append(h('button', { type: 'button', class: 'btn btn-secondary',
      text: t('启动源实例并读取应用'), onclick: source.onchange }));
  }
}
