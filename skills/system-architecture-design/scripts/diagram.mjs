#!/usr/bin/env node
// diagram kit 명령. 외부 패키지 없이 Node와 설치된 Chrome만 쓴다.
//
//   node diagram.mjs build <spec.json> [out.html]      명세 → 오프라인 단일 HTML
//   node diagram.mjs check <out.html>                  모든 보기를 그려 겹침·라벨·경로 검사(오류 있으면 종료 코드 1)
//   node diagram.mjs png <out.html> [--views a,b] [--scale 2] [--out dir]   (다크 한 가지 테마)
//   node diagram.mjs all <spec.json> [out.html] [png 옵션]   build → check → png
//
// Chrome 위치는 CHROME 환경변수로 바꿀 수 있다.
import { readFileSync, writeFileSync, mkdtempSync, rmSync, existsSync, mkdirSync, statSync, unlinkSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, dirname, resolve, basename } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const kit = join(here, '..', 'assets', 'diagram-kit');

function chromePath() {
  const cands = [
    process.env.CHROME,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
  ].filter(Boolean);
  const found = cands.find((p) => existsSync(p));
  if (!found) throw new Error('Chrome을 찾지 못했습니다. CHROME 환경변수로 경로를 지정하세요.');
  return found;
}

// 헤드리스 Chrome은 일을 마쳐도 업데이트 도우미 때문에 끝나지 않을 때가 있다.
// 결과(DOM 끝 또는 스크린샷 파일)를 확인하면 직접 끝낸다.
function chromeOnce(args, url, { screenshot } = {}, limitMs = 25000) {
  const profile = mkdtempSync(join(tmpdir(), 'dk-chrome-'));
  return new Promise((resolveP, reject) => {
    // detached로 새 프로세스 그룹을 만들어, 끝낼 때 GPU·utility 보조 프로세스까지 함께 끝낸다
    const child = spawn(chromePath(), [
      '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
      '--disable-background-networking', '--disable-component-update', '--disable-extensions',
      '--disable-features=Translate,OptimizationHints,MediaRouter', '--no-service-autorun',
      '--hide-scrollbars', '--allow-file-access-from-files', `--user-data-dir=${profile}`,
      '--virtual-time-budget=4000', ...args, url,
    ], { stdio: ['ignore', 'pipe', 'ignore'], detached: true });
    let out = '';
    let done = false;
    const finish = (err) => {
      if (done) return;
      done = true;
      clearInterval(poll); clearTimeout(limit);
      try { process.kill(-child.pid, 'SIGKILL'); } catch { try { child.kill('SIGKILL'); } catch {} }
      setTimeout(() => rmSync(profile, { recursive: true, force: true }), 300);
      err ? reject(err) : resolveP(out);
    };
    child.stdout.on('data', (d) => { out += d; if (!screenshot && /<\/html>\s*$/.test(out)) finish(); });
    child.on('exit', () => finish());
    let lastSize = -1;
    const poll = setInterval(() => {
      if (!screenshot || !existsSync(screenshot)) return;
      const size = statSync(screenshot).size;
      if (size > 0 && size === lastSize) finish();
      lastSize = size;
    }, 250);
    const limit = setTimeout(() => finish(new Error(`Chrome 시간 초과: ${url}`)), limitMs);
  });
}
// 헤드리스 Chrome은 가끔 시작 단계에서 멈춘다. 시간 초과면 새 프로필로 두 번까지 다시 띄운다.
async function chrome(args, url, opts = {}) {
  let last;
  for (let i = 0; i < 3; i++) {
    try { return await chromeOnce(args, url, opts); } catch (e) { last = e; }
  }
  throw last;
}

function build(specPath, outPath) {
  const specText = readFileSync(specPath, 'utf8');
  const spec = JSON.parse(specText);
  const out = outPath || specPath.replace(/(\.diagram)?\.json$/, '.html');
  const safe = (s) => s.replace(/<\/script/gi, '<\\/script');
  const js = withRouteSupport(readFileSync(join(kit, 'kit.js'), 'utf8'));
  const html = readFileSync(join(kit, 'template.html'), 'utf8')
    .replace('__TITLE__', () => spec.title.replace(/</g, '&lt;'))
    .replace('__CSS__', () => readFileSync(join(kit, 'kit.css'), 'utf8'))
    .replace('__SPEC__', () => safe(JSON.stringify(spec, null, 1)))
    .replace('__JS__', () => safe(js));
  writeFileSync(out, html);
  console.log(`build: ${out}`);
  return out;
}

// The checked-in diagram kit still stores view IDs in its navigation stack.
// Adapt only the generated HTML so stable semantic routes are used in the URL.
function withRouteSupport(source) {
  const byView = '  const byView = new Map(views.map((v) => [v.id, v]));';
  const withRoutes = `${byView}\n  const routeById = new Map(views.map((v) => [v.id, v.route || v.id]));\n  const idByRoute = new Map([...routeById].map(([id, route]) => [route, id]));`;
  if (!source.includes(byView)) throw new Error('diagram kit route adapter: view map anchor not found');
  let adapted = source.replace(byView, withRoutes);

  const save = `      const st = { dk: stack.map((s) => ({ id: s.id, origin: s.origin, view: s.view })) };\n      try { replace ? history.replaceState(st, '', '#' + stack.map((s) => s.id).join('/')) : history.pushState(st, '', '#' + stack.map((s) => s.id).join('/')); }`;
  const routedSave = `      const st = { dk: stack.map((s) => ({ id: s.id, origin: s.origin, view: s.view })) };\n      const current = stack[stack.length - 1];\n      const route = routeById.get(current.id);\n      const url = '#/' + route;\n      try { replace ? history.replaceState(st, '', url) : history.pushState(st, '', url); }`;
  if (!adapted.includes(save)) throw new Error('diagram kit route adapter: history save anchor not found');
  adapted = adapted.replace(save, routedSave);

  const initial = `    const initial = (history.state && history.state.dk) || location.hash.slice(1).split('/').filter((id) => byView.has(id)).map((id) => ({ id }));`;
  const routedInitial = `    const routeStack = (hash) => {\n      const raw = hash.slice(1);\n      if (raw.startsWith('/')) {\n        const route = raw.slice(1);\n        const target = idByRoute.get(route);\n        if (!target) return [];\n        const parts = route.split('/');\n        const ids = [];\n        for (let i = 0; i < parts.length; i++) {\n          const id = idByRoute.get(parts.slice(0, i + 1).join('/'));\n          if (!id || (i > 0 && ![...(byView.get(ids[i - 1]).nodes || []), ...(byView.get(ids[i - 1]).groups || [])].some((item) => item.drill === id))) return [{ id: target }];\n          ids.push(id);\n        }\n        return ids.map((id) => ({ id }));\n      }\n      return raw.split('/').filter((id) => byView.has(id)).map((id) => ({ id }));\n    };\n    const validHistoryStack = (state, hash) => {\n      const saved = state && state.dk;\n      if (!Array.isArray(saved) || !saved.length || saved.some((item) => !item || !byView.has(item.id))) return false;\n      for (let i = 1; i < saved.length; i++) {\n        if (![...(byView.get(saved[i - 1].id).nodes || []), ...(byView.get(saved[i - 1].id).groups || [])].some((item) => item.drill === saved[i].id)) return false;\n      }\n      const raw = hash.slice(1);\n      return raw.startsWith('/')\n        ? routeById.get(saved[saved.length - 1].id) === raw.slice(1)\n        : saved.map((item) => item.id).join('/') === raw;\n    };\n    const initial = validHistoryStack(history.state, location.hash) ? history.state.dk : routeStack(location.hash);`;
  if (!adapted.includes(initial)) throw new Error('diagram kit route adapter: initial route anchor not found');
  adapted = adapted.replace(initial, routedInitial);
  return adapted;
}

function readEmbeddedSpec(htmlPath) {
  const html = readFileSync(htmlPath, 'utf8');
  const match = html.match(/<script type="application\/json" id="dk-spec">([\s\S]*?)<\/script>/);
  if (!match) throw new Error('HTML 안에서 dk-spec 명세를 찾지 못했습니다.');
  return JSON.parse(match[1]);
}

function drillTargets(view) {
  return [...(view.nodes || []), ...(view.groups || [])]
    .map((item) => item.drill)
    .filter(Boolean);
}

function validateRoutes(spec) {
  const problems = [];
  const views = Array.isArray(spec.views) ? spec.views : [];
  const routes = new Map();
  const byId = new Map(views.map((view) => [view.id, view]));

  for (const view of views) {
    const explicit = Object.hasOwn(view, 'route');
    const route = explicit ? view.route : view.id;
    if (typeof route !== 'string' || !route.trim()) {
      problems.push({ level: 'error', view: view.id || '(id 없음)', msg: 'route가 비어 있거나 문자열이 아니다' });
      continue;
    }
    if (explicit && !/^[a-z0-9]+(?:-[a-z0-9]+)*(?:\/[a-z0-9]+(?:-[a-z0-9]+)*)*$/.test(route)) {
      problems.push({ level: 'error', view: view.id || '(id 없음)', msg: `route 형식이 잘못됐다: ${route} (소문자 영문·숫자와 하이픈을 /로 구분)` });
    }
    if (routes.has(route)) {
      problems.push({ level: 'error', view: view.id || '(id 없음)', msg: `중복 route: ${route} (${routes.get(route)}와 충돌)` });
    } else routes.set(route, view.id);
  }

  for (const [route, childId] of routes) {
    const parts = route.split('/');
    for (let i = 1; i < parts.length; i++) {
      const parentRoute = parts.slice(0, i).join('/');
      const parentId = routes.get(parentRoute);
      const nestedRoute = parts.slice(0, i + 1).join('/');
      const nestedId = routes.get(nestedRoute);
      if (!nestedId) {
        problems.push({ level: 'error', view: childId, msg: `잘못된 깊이 route: 상위 route ${nestedRoute}가 없다 (${route})` });
        break;
      }
      if (!parentId) {
        problems.push({ level: 'error', view: childId, msg: `잘못된 깊이 route: 상위 route ${parentRoute}가 없다 (${route})` });
        break;
      }
      const parent = byId.get(parentId);
      if (!drillTargets(parent).includes(nestedId)) {
        problems.push({ level: 'error', view: nestedId || childId, msg: `잘못된 깊이 route: ${parentRoute}에서 ${nestedRoute}로 이어지는 drill이 없다` });
        break;
      }
    }
  }
  return problems;
}

async function lint(htmlPath) {
  const url = pathToFileURL(resolve(htmlPath)).href + '?lint=all';
  const dom = await chrome(['--dump-dom'], url);
  const m = dom.match(/<script type="application\/json" id="dk-lint">([\s\S]*?)<\/script>/);
  if (!m) throw new Error('검사 결과를 읽지 못했습니다(스크립트 오류일 수 있습니다). 브라우저에서 ?lint=1로 열어 확인하세요.');
  return JSON.parse(m[1]);
}

async function check(htmlPath) {
  const routeProblems = validateRoutes(readEmbeddedSpec(htmlPath));
  const r = await lint(htmlPath);
  const problems = [...r.problems, ...routeProblems];
  const errors = problems.filter((p) => p.level === 'error');
  const warns = r.problems.filter((p) => p.level === 'warn');
  for (const p of problems) console.log(`${p.level === 'error' ? '오류' : '경고'} [${p.view}] ${p.msg}`);
  console.log(`check: 보기 ${Object.keys(r.views).length}개 · 오류 ${errors.length} · 경고 ${warns.length}`);
  return { ...r, problems, errors };
}

async function png(htmlPath, opts, sizes) {
  sizes = sizes || (await lint(htmlPath)).views;
  const views = opts.views ? opts.views.split(',') : Object.keys(sizes);

  const scale = Number(opts.scale || 2);
  const outDir = resolve(opts.out || dirname(htmlPath));
  mkdirSync(outDir, { recursive: true });
  const base = basename(htmlPath).replace(/\.html$/, '');
  for (const v of views) {
    const s = sizes[v];
    if (!s) { console.log(`png: 보기 ${v} 없음`); continue; }
    {
      const file = join(outDir, `${base}-${v}.png`);
      const url = pathToFileURL(resolve(htmlPath)).href + `?export=${encodeURIComponent(v)}`;
      if (existsSync(file)) unlinkSync(file);
      await chrome([`--screenshot=${file}`, `--window-size=${s.w},${s.h}`, `--force-device-scale-factor=${scale}`], url, { screenshot: file });
      console.log(`png: ${file}`);
    }
  }
}

function parseOpts(rest) {
  const o = {}; const pos = [];
  for (let i = 0; i < rest.length; i++) {
    if (rest[i].startsWith('--')) o[rest[i].slice(2)] = rest[++i];
    else pos.push(rest[i]);
  }
  return { o, pos };
}

const [cmd, ...rest] = process.argv.slice(2);
const { o, pos } = parseOpts(rest);
try {
  if (cmd === 'build') build(pos[0], pos[1]);
  else if (cmd === 'check') { if ((await check(pos[0])).errors.length) process.exit(1); }
  else if (cmd === 'png') await png(pos[0], o);
  else if (cmd === 'all') {
    const html = build(pos[0], pos[1]);
    const r = await check(html);
    await png(html, o, r.views);
    if (r.errors.length) process.exit(1);
  } else {
    console.log('사용법: node diagram.mjs build|check|png|all … (파일 머리 주석 참고)');
    process.exit(2);
  }
} catch (e) {
  console.error(String(e.message || e));
  process.exit(2);
}
