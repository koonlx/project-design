#!/usr/bin/env python3
"""DDL에서 ERD 보기를 만들어 diagram kit 명세에 넣는다.

손으로 DDL을 파싱하지 않는다. 실제 DB 엔진에 DDL을 올리고 카탈로그를 읽는다.
- sqlite: DDL 파일을 정한 순서로 메모리 SQLite에 올리고 PRAGMA table_info·foreign_key_list로 읽는다.
  가상표(FTS5 등)와 그 shadow 표는 뺀다.
- postgres: 임시 로컬 클러스터(initdb, 유닉스 소켓만)에 prelude와 migration을 올리고 pg_catalog로 읽는다.
  운영 DB에는 연결하지 않는다. 작업이 끝나면 클러스터를 지운다.

표가 많으면 `areas`로 나눠 저장소 → 영역 지도 → 영역 ERD 두 단계 깊이로 만든다. 표가 적으면 ERD 한 장이다.
설정 형식은 references/spec-format.md의 "ERD 생성 설정"을 따른다.

사용: python3 erd.py <설정.erd.json>   (설정 파일 기준 상대 경로를 쓴다)
"""
import collections
import json
import os
import re
import shutil
import socket
import sqlite3
import subprocess
import sys
import tempfile
from pathlib import Path

TOOL = 'erd.py'


def fail(msg):
    sys.exit(f'erd: {msg}')


# ───── 모형: {id: {label, origin, columns:[(name,type,notnull,pk)], fks:[{ref,from,to}], uniques:[[...]]}} ─────

def load_sqlite(db, base):
    src = db['sources']
    if isinstance(src, list):
        files = [base / p for p in src]
    else:
        d = base / src['dir']
        ext = src.get('ext', '.sql')
        if 'orderFrom' in src:
            text = (base / src['orderFrom']).read_text()
            m = re.search(src['orderPattern'], text, re.S)
            if not m:
                fail(f"{db['id']}: orderPattern이 {src['orderFrom']}에서 맞지 않는다")
            names = re.findall(r'"([^"]+)"', m.group(1))
            files = [d / f'{n}{ext}' for n in names]
        else:
            files = sorted(d.glob(f'*{ext}'))
    con = sqlite3.connect(':memory:')
    origin = {}
    for f in files:
        before = {r[0] for r in con.execute("select name from sqlite_master where type='table'")}
        try:
            con.executescript(f.read_text())
        except sqlite3.Error as e:
            fail(f'{f}: {e}')
        for t in {r[0] for r in con.execute("select name from sqlite_master where type='table'")} - before:
            origin[t] = f.stem
    virtual = {r[0]: r[1] for r in con.execute("select name, sql from sqlite_master where type='table' and sql like 'CREATE VIRTUAL%'")}
    skipped = [t for t in origin if t in virtual or any(t.startswith(v + '_') for v in virtual)]
    model = {}
    for t in origin:
        if t in skipped:
            continue
        info = con.execute(f"pragma table_info('{t}')").fetchall()  # cid, name, type, notnull, dflt, pk
        groups = collections.defaultdict(list)
        for (fid, seq, ref, frm, to, *_r) in con.execute(f"pragma foreign_key_list('{t}')").fetchall():
            groups[fid].append((seq, ref, frm, to))
        fks = []
        for parts in groups.values():
            parts.sort()
            ref, frm, to = parts[0][1], [p[2] for p in parts], [p[3] for p in parts]
            if to[0] is None:  # 참조 열을 생략하면 상대 표의 PK
                to = [c[1] for c in sorted(con.execute(f"pragma table_info('{ref}')").fetchall(), key=lambda c: c[5]) if c[5] > 0]
            fks.append({'ref': ref, 'from': frm, 'to': to})
        uniques = []
        for (_s, name, unique, how, partial) in con.execute(f"pragma index_list('{t}')").fetchall():
            if unique and how in ('u', 'c') and not partial:  # PK 자동 색인·부분 색인은 빼고 UNIQUE만
                uniques.append([r[2] for r in con.execute(f"pragma index_info('{name}')").fetchall()])
        model[t] = {'label': t, 'origin': origin[t], 'columns': [(c[1], (c[2] or 'ANY').upper(), bool(c[3]), c[5] > 0) for c in info], 'fks': fks, 'uniques': uniques}
    mods = sorted({re.search(r'using\s+(\w+)', s, re.I).group(1).upper() for s in virtual.values() if re.search(r'using\s+(\w+)', s, re.I)})
    excluded = f"{'·'.join(mods) or '가상'} 가상표({', '.join(sorted(virtual))})와 그 shadow 표는 세지 않았다." if virtual else None
    return model, excluded


PG_TYPE = {'timestamp with time zone': 'timestamptz', 'timestamp without time zone': 'timestamp', 'character varying': 'varchar',
           'double precision': 'float8', 'time with time zone': 'timetz', 'time without time zone': 'time'}

PG_QUERY = r"""
select json_build_object(
 'tables', (select json_agg(json_build_object('schema', n.nspname, 'name', c.relname, 'oid', c.oid) order by n.nspname, c.relname)
            from pg_class c join pg_namespace n on n.oid = c.relnamespace
            where c.relkind in ('r','p') and n.nspname not in ('pg_catalog','information_schema') and n.nspname not like 'pg_toast%'),
 'columns', (select json_agg(json_build_object('oid', a.attrelid, 'name', a.attname, 'type', format_type(a.atttypid, a.atttypmod), 'notnull', a.attnotnull) order by a.attrelid, a.attnum)
            from pg_attribute a join pg_class c on c.oid = a.attrelid join pg_namespace n on n.oid = c.relnamespace
            where a.attnum > 0 and not a.attisdropped and c.relkind in ('r','p') and n.nspname not in ('pg_catalog','information_schema')),
 'constraints', (select json_agg(json_build_object('oid', k.conrelid, 'type', k.contype, 'ref', k.confrelid,
                  'cols', (select json_agg(a.attname order by x.ord) from unnest(k.conkey) with ordinality x(n, ord) join pg_attribute a on a.attrelid = k.conrelid and a.attnum = x.n),
                  'refcols', (select json_agg(a.attname order by x.ord) from unnest(k.confkey) with ordinality x(n, ord) join pg_attribute a on a.attrelid = k.confrelid and a.attnum = x.n)))
            from pg_constraint k where k.contype in ('p','u','f') and k.conrelid <> 0)
)
"""


def load_postgres(db, base):
    pg_bin = os.environ.get('PG_BIN')
    exe = lambda n: str(Path(pg_bin) / n) if pg_bin else (shutil.which(n) or fail(f'{n}을 찾지 못했다. PG_BIN으로 PostgreSQL bin 폴더를 지정한다'))
    sources = [base / p for p in db.get('prelude', [])] + sorted((base / db['migrations']).glob('*.sql'))
    with socket.socket() as s:
        s.bind(('127.0.0.1', 0))
        port = str(s.getsockname()[1])
    root = Path(tempfile.mkdtemp(prefix='erd-pg-'))
    data = root / 'data'

    env = {**os.environ, 'LC_ALL': 'C'}  # macOS에서 로케일이 없으면 postmaster가 시작 단계에서 멈춘다

    def run(*args):
        r = subprocess.run(args, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, env=env)
        if r.returncode:
            fail(f'{Path(args[0]).name} 실패\n{r.stderr.strip() or r.stdout.strip()}')
        return r.stdout

    try:
        run(exe('initdb'), '-D', str(data), '-A', 'trust', '--no-locale', '--encoding=UTF8')
        run(exe('pg_ctl'), '-D', str(data), '-l', str(root / 'server.log'), '-o', f"-F -k {root} -p {port} -h ''", '-w', 'start')
        try:
            psql = [exe('psql'), '-X', '-q', '-h', str(root), '-p', port, '-d', 'postgres', '-v', 'ON_ERROR_STOP=1']
            for f in sources:
                run(*psql, '-f', str(f))
            raw = json.loads(run(*psql, '-At', '-c', PG_QUERY))
        finally:
            run(exe('pg_ctl'), '-D', str(data), '-m', 'fast', '-w', 'stop')
    finally:
        shutil.rmtree(root, ignore_errors=True)

    schemas = db.get('schemas', ['public'])
    by_oid = {t['oid']: t for t in raw['tables']}
    names = collections.Counter(t['name'] for t in raw['tables'])
    tid = lambda t: t['name'] if names[t['name']] == 1 else f"{t['schema']}_{t['name']}"
    cols = collections.defaultdict(list)
    for c in raw['columns'] or []:
        cols[c['oid']].append(c)
    cons = collections.defaultdict(list)
    for k in raw['constraints'] or []:
        cons[k['oid']].append(k)
    model = {}
    for t in raw['tables']:
        pk = next((k['cols'] for k in cons[t['oid']] if k['type'] == 'p'), [])
        model[tid(t)] = {
            'label': t['name'] if t['schema'] in schemas[:1] else f"{t['schema']}.{t['name']}",
            'origin': t['schema'],
            'columns': [(c['name'], PG_TYPE.get(c['type'], c['type']), c['notnull'], c['name'] in pk) for c in cols[t['oid']]],
            'fks': [{'ref': tid(by_oid[k['ref']]), 'from': k['cols'], 'to': k['refcols']} for k in cons[t['oid']] if k['type'] == 'f'],
            'uniques': [k['cols'] for k in cons[t['oid']] if k['type'] == 'u'],
        }
    return model, None


# ───── 그리기 ─────

def column_rows(t, stub):
    fk_cols = {c for fk in t['fks'] for c in fk['from']}
    uq_cols = {u[0] for u in t['uniques'] if len(u) == 1}
    rows = []
    for (name, typ, notnull, pk) in t['columns']:
        if stub and not pk:
            continue
        key = 'PK·FK' if pk and name in fk_cols else 'PK' if pk else 'FK' if name in fk_cols else 'UQ' if name in uq_cols else ''
        typ = typ + ('' if notnull or pk else '?')
        rows.append([name, typ, key] if key else [name, typ])
    return rows


def layout(model, ts, stubs):
    inside = set(ts)
    parents = {t: {fk['ref'] for fk in model[t]['fks'] if fk['ref'] in inside and fk['ref'] != t} for t in ts}
    depth = {}

    def dep(t, seen=()):
        if t in depth:
            return depth[t]
        if t in seen:
            return 0
        depth[t] = 0 if not parents[t] else 1 + max(dep(p, seen + (t,)) for p in parents[t])
        return depth[t]

    for t in ts:
        dep(t)
    first = 1 if stubs else 0
    colmap = collections.defaultdict(list)
    for t in sorted(ts):
        colmap[depth[t] + first].append(t)
    if stubs:
        colmap[0] = sorted(stubs)
    # 줄 순서: 이웃(참조하는·받는 표)의 평균 줄로 정렬해 선을 짧게 한다
    rowpos = {t: i for c in colmap for i, t in enumerate(colmap[c])}
    nbr = collections.defaultdict(set)
    for t in ts:
        for fk in model[t]['fks']:
            if fk['ref'] in rowpos and fk['ref'] != t:
                nbr[t].add(fk['ref'])
                nbr[fk['ref']].add(t)
    for _ in range(4):
        for c in sorted(colmap):
            colmap[c].sort(key=lambda t: (sum(rowpos[n] for n in nbr[t]) / len(nbr[t])) if nbr[t] else rowpos[t])
            for i, t in enumerate(colmap[c]):
                rowpos[t] = i
    return colmap


def erd_view(model, vid, ts, *, title, status, question, caption, group, stub_group, notes, layout_opts):
    ts = sorted(ts)
    inside = set(ts)
    stubs = sorted({fk['ref'] for t in ts for fk in model[t]['fks'] if fk['ref'] not in inside})
    colmap = layout(model, ts, stubs)
    tables = []
    for c, lst in sorted(colmap.items()):
        for r, t in enumerate(lst):
            tables.append({'id': t, 'label': model[t]['label'], 'col': c, 'row': r, 'columns': column_rows(model[t], t in stubs),
                           'group': stub_group(t)['id'] if t in stubs else group['id']})
    rels = []
    for t in ts:
        info = {c[0]: c for c in model[t]['columns']}
        pk = sorted(c[0] for c in model[t]['columns'] if c[3])
        for fk in model[t]['fks']:
            if fk['ref'] == t:
                continue
            one = sorted(fk['from']) == pk or any(sorted(u) == sorted(fk['from']) for u in model[t]['uniques'])
            nullable = any(not info[c][2] and not info[c][3] for c in fk['from'])
            rels.append({'from': f"{t}.{fk['from'][0]}", 'to': f"{fk['ref']}.{fk['to'][0]}", 'card': '1:1' if one else 'N:1', **({'toOptional': True} if nullable else {})})
    groups = [group]
    for g in {stub_group(t)['id']: stub_group(t) for t in stubs}.values():
        groups.append(g)
    auto = ['열 타입 뒤 ?는 NULL을 허용한다는 뜻이다. 복합 외래 키는 첫 열끼리 잇고, 모든 관계는 DB가 강제한다.']
    self_refs = sorted({t for t in ts for fk in model[t]['fks'] if fk['ref'] == t})
    if self_refs:
        auto.append('같은 표를 참조하는 외래 키가 있다: ' + ', '.join(self_refs) + '.')
    if stubs:
        auto.append(f'왼쪽 "{stub_group(stubs[0])["label"]}"의 표는 이 보기의 표가 참조하는 대상이며 키 열만 보인다.')
    view = {'id': vid, 'nav': False, 'type': 'erd', 'title': title, 'status': status, 'question': question, 'caption': caption,
            'layout': layout_opts, 'groups': groups, 'tables': tables, 'relations': rels, 'notes': auto + list(notes), 'generatedBy': TOOL}
    return view


def build_views(db, model, excluded):
    status = db.get('status', 'current')
    badge = db.get('badge', '')
    lay = db.get('layout', {'colGap': 120, 'rowGap': 28, 'pack': 'columns'})
    if 'expectTables' in db and len(model) != db['expectTables']:
        fail(f"{db['id']}: 표 {len(model)}개를 읽었다. 설정의 expectTables는 {db['expectTables']}다")
    scope = [t for t, v in model.items() if db['engine'] != 'postgres' or v['origin'] in db.get('schemas', ['public'])]

    if db['engine'] == 'postgres':
        def stub_group(t):
            s = model[t]['origin']
            meta = db.get('schemaGroups', {}).get(s, {})
            return {'id': f'schema-{s}', 'label': s, 'badge': meta.get('badge', '다른 스키마'), 'kind': meta.get('kind', 'compute')}
    else:
        def stub_group(_t):
            return {'id': 'others', 'label': '다른 영역', 'badge': '참조 대상 · 키만', 'kind': 'compute'}

    if not db.get('areas'):
        main = db.get('group', {})
        group = {'id': 'main', 'label': main.get('label', db['title']), 'badge': main.get('badge', badge), 'kind': main.get('kind', 'store')}
        v = erd_view(model, f"erd-{db['id']}", scope, title=db.get('viewTitle', f"{db['title']} ERD"), status=status,
                     question=db.get('question', f"{db['title']}의 표는 어떤 키로 이어지나?"),
                     caption=db.get('caption', f'DDL에서 읽은 표 {len(scope)}개. 오른쪽 표가 왼쪽 표를 참조한다.'),
                     group=group, stub_group=stub_group, notes=([excluded] if excluded else []) + db.get('notes', []), layout_opts=lay)
        return [v], len(scope)

    # 영역 나누기: 같은 원본 파일에서 match가 맞는 영역이 먼저, 그다음 match 없는 영역
    areas = db['areas']
    area_of = {}
    for t in scope:
        cands = [a for a in areas if a.get('file', model[t]['origin']) == model[t]['origin']]
        hit = [a for a in cands if 'match' in a and re.search(a['match'], t)] or [a for a in cands if 'match' not in a]
        if not hit:
            fail(f"{db['id']}: 표 {t}({model[t]['origin']})가 어느 영역에도 들지 않는다")
        area_of[t] = hit[0]['id']
    members = collections.defaultdict(list)
    for t in scope:
        members[area_of[t]].append(t)
    empty = [a['id'] for a in areas if not members[a['id']]]
    if empty:
        fail(f"{db['id']}: 표가 없는 영역 {', '.join(empty)}")

    cross = collections.Counter()
    for t in scope:
        for fk in model[t]['fks']:
            if fk['ref'] in area_of and area_of[fk['ref']] != area_of[t]:
                cross[(area_of[t], area_of[fk['ref']])] += 1
    m = db.get('map', {})
    file_of = lambda a: a.get('file') or model[members[a['id']][0]]['origin']
    ext = db.get('ext', '.sql') if db['engine'] == 'sqlite' else ''
    domain = {
        'id': f"erd-{db['id']}", 'nav': False, 'title': m.get('title', f"{db['title']} · 영역 지도"), 'status': status,
        'question': m.get('question', f'{len(scope)}개 표는 어떤 영역으로 나뉘고, 영역끼리 어떻게 참조하나?'),
        'caption': m.get('caption', '영역을 누르면 그 영역의 ERD로 들어간다. 화살표는 참조하는 영역에서 참조받는 영역으로 가고, 숫자는 외래 키 수다.'),
        'layout': m.get('layout', {'colGap': 112, 'rowGap': 56}),
        'groups': [{'id': db['id'], 'label': db['title'], 'badge': f"{badge} · {len(scope)}개 표" if badge else f'{len(scope)}개 표', 'kind': 'store'}],
        'nodes': [], 'edges': [],
        'notes': ([excluded] if excluded else []) + ['영역 사이 관계는 모두 DDL의 외래 키다. 영역 안 ERD에서 열 단위로 볼 수 있다.'] + m.get('notes', []),
        'generatedBy': TOOL,
    }
    for i, a in enumerate(areas):
        domain['nodes'].append({'id': a['id'], 'label': a['label'], 'sub': f"{file_of(a)}{ext} · 표 {len(members[a['id']])}개", 'kind': 'store',
                                'group': db['id'], 'col': a.get('col', i % 4), 'row': a.get('row', i // 4), 'drill': f"erd-{a['id']}"})
    for (a, b), n in sorted(cross.items(), key=lambda x: (-x[1], x[0])):
        domain['edges'].append({'from': a, 'to': b, 'label': f'참조 {n}'})
    views = [domain]
    for a in areas:
        f = file_of(a)
        ts = members[a['id']]
        views.append(erd_view(
            model, f"erd-{a['id']}", ts, title=f"{a['label']} ERD", status=status,
            question=a.get('question', f"{a['label']} 영역의 표는 어떤 키로 서로·다른 영역에 이어지나?"),
            caption=a.get('caption', f"{badge + '의 ' if badge else ''}{f}{ext}에서 읽은 표 {len(ts)}개. 오른쪽 표가 왼쪽 표를 참조한다."),
            group={'id': 'area', 'label': a['label'], 'badge': f'{f}{ext} · 표 {len(ts)}개', 'kind': 'store'},
            stub_group=stub_group, notes=a.get('notes', []), layout_opts=a.get('layout', lay)))
    return views, len(scope)


def main():
    if len(sys.argv) != 2:
        fail('사용: python3 erd.py <설정.erd.json>')
    cfg_path = Path(sys.argv[1]).resolve()
    cfg = json.loads(cfg_path.read_text())
    here = cfg_path.parent
    base = (here / cfg.get('root', '.')).resolve()
    spec_path = here / cfg['spec']
    spec = json.loads(spec_path.read_text())

    made, entries = [], []
    for db in cfg['databases']:
        model, excluded = (load_sqlite if db['engine'] == 'sqlite' else load_postgres if db['engine'] == 'postgres' else fail(f"엔진 {db['engine']}"))(db, base)
        views, n = build_views(db, model, excluded)
        if db.get('route'):
            area_routes = {f"erd-{area['id']}": area.get('route', f"{db['route']}/{area['id']}") for area in db.get('areas', [])}
            for view in views:
                view['route'] = area_routes.get(view['id'], db['route'])
        made += views
        entries += [(e, f"erd-{db['id']}") for e in db.get('entries', [])]
        print(f"{db['id']}: 표 {n}개 → 보기 {len(views)}개")

    ids = {v['id'] for v in made}
    old = spec['views']
    clash = [v['id'] for v in old if v['id'] in ids and v.get('generatedBy') != TOOL and not v['id'].startswith('erd-')]
    if clash:
        fail(f"손으로 만든 보기와 id가 겹친다: {', '.join(clash)}")
    keep = [v for v in old if v['id'] not in ids and v.get('generatedBy') != TOOL]
    first = next((i for i, v in enumerate(old) if v['id'] in ids or v.get('generatedBy') == TOOL), None)
    at = len(keep) if first is None else sum(1 for v in old[:first] if v in keep)
    spec['views'] = keep[:at] + made + keep[at:]

    byid = {v['id']: v for v in spec['views']}
    for e, target in entries:
        v = byid.get(e['view']) or fail(f"입구 보기 {e['view']}가 없다")
        key, coll = ('node', 'nodes') if 'node' in e else ('group', 'groups')
        item = next((x for x in v.get(coll, []) if x['id'] == e[key]), None) or fail(f"입구 {e['view']}의 {e[key]}가 없다")
        item['drill'] = target
    spec_path.write_text(json.dumps(spec, ensure_ascii=False, indent=1) + '\n')
    print(f'명세: {spec_path} · ERD 보기 {len(made)}개')


if __name__ == '__main__':
    main()
