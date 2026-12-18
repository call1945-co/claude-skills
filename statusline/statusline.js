/**
 * J.A.R.V.I.S. Vitals — Claude Code 상태줄
 *
 * JARVIS │ 모델 · 추론 강도 │ 턴 · 응답 속도 │ 컨텍스트 │ 캐시 남은 시간 │ 5h/7d 한도 │ 비용 │ 폴더 ⎇ 브랜치 │ WT 작업 worktree ⎇ 브랜치 ●↑↓ │ MR 머지 대기
 * 프롬프트 캐시(1시간)가 만료되기 10분·5분 전에 Windows 알림을 띄운다 (notify.ps1).
 *
 * settings.json: "statusLine": { "type": "command",
 *   "command": "node <설치 폴더>/statusline.js", "refreshInterval": 10 }
 * 설정은 같은 폴더 config.json (config.example.json 참고). 없으면 MR 칸만 빠진다.
 * refreshInterval 이 있어야 쉬는 동안에도 카운트다운이 줄고 알림이 나간다.
 * 이 PC 는 node 기동만 0.3초라 세션이 여럿이면 주기를 너무 줄이지 않는다.
 *
 * - 턴: 대화 기록(transcript)의 서로 다른 promptId 개수. 읽은 위치를 state 에 남겨 덧붙은 부분만 읽는다.
 * - 응답 속도: 메인 대화 요청이 1건 늘었을 때 마지막 응답 출력 토큰 ÷ 그 사이 늘어난 API 시간.
 *   첫 토큰까지 기다린 시간이 포함되고, 서브에이전트가 동시에 돌면 낮게 나온다 (근사치).
 * - 캐시: Claude Code 가 주는 prompt_cache.expires_at 그대로. 5분 캐시(ttl 5m)는 표시만 하고 알리지 않는다.
 * - MR·worktree 상태: glab·git 은 느려서 백그라운드로 갱신하고(MR 5분, worktree 1분) 캐시를 보여 준다.
 * - 브랜치: git 을 띄우지 않고 .git/HEAD 를 직접 읽는다. 환경 브랜치(develop·staging·main)는 직접 커밋 금지라 빨간색.
 *
 * @author ryankim
 * @since 2026-11-09
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const CFG = loadConfig(path.join(__dirname, 'config.json'));
const NAME = CFG.name || 'JARVIS';
const STATE_DIR = path.join(__dirname, 'state');
const MARK_DIR = path.join(STATE_DIR, 'notified');
const NOTIFY_PS1 = path.join(__dirname, 'notify.ps1');

const NOTIFY_AT_MIN = [10, 5];
const CACHE_WARN_S = 20 * 60;
const CACHE_ALERT_S = 10 * 60;
const MIN_TOKENS = 20;      // 이보다 짧은 응답은 도구 호출 껍데기라 속도 측정에서 뺀다
const MIN_SECONDS = 0.5;
const MAX_SPEED = 1000;
const READ_CHUNK = 8 << 20;
const STALE_MS = 3 * 24 * 3600 * 1000;
const ENV_BRANCHES = new Set(CFG.envBranches || ['develop', 'staging', 'main', 'master']);
const BASE_BRANCH = CFG.baseBranch || 'develop';
const BRANCH_MAX = 40;

// 머지 대기 MR 을 볼 GitLab 저장소 (표시 이름, 로컬 경로)
const MR_REPOS = (CFG.mrRepos || []).filter(r => r && r.label && r.path).map(r => [r.label, r.path]);
const MR_TTL_MS = 5 * 60 * 1000;
const WT_TTL_MS = 60 * 1000;
const LOCK_STALE_MS = 2 * 60 * 1000;
const MR_SHOW_MAX = 3;

const C = { dim: '\x1b[2m', bold: '\x1b[1m', reset: '\x1b[0m', g: '\x1b[32m', y: '\x1b[33m', r: '\x1b[31m', c: '\x1b[36m', m: '\x1b[35m' };
const SEP = C.dim + ' │ ' + C.reset;
const dim = s => C.dim + s + C.reset;

// 상태줄이 띄운 백그라운드 갱신 (glab·git 은 느려서 상태줄 안에서 기다리지 않는다)
if (process.argv[2] === '--refresh') {
  try { runRefresh(process.argv[3], process.argv[4]); } catch (_) {}
  process.exit(0);
}

let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => (raw += chunk));
process.stdin.on('end', () => {
  let d = {};
  try { d = JSON.parse(raw.replace(/^\uFEFF/, '')); } catch (_) {}
  let out;
  try {
    out = render(d);
  } catch (e) {
    out = C.bold + C.c + NAME + C.reset + SEP + dim('statusline error: ' +((e && e.message) || e));
  }
  process.stdout.write(out);
});

function render(d) {
  const sid = String(d.session_id || '').replace(/[^A-Za-z0-9-]/g, '');
  const stateFile = sid ? path.join(STATE_DIR, sid + '.json') : null;
  const st = loadState(stateFile);
  const before = JSON.stringify(st);

  const turn = countTurns(st, d.transcript_path, d.prompt_id);
  const speed = updateSpeed(st, d);
  const parts = [C.bold + C.c + NAME + C.reset];

  // 모델
  const model = d.model && (d.model.display_name || d.model.id);
  if (model) parts.push(C.m + model + C.reset + effortText(d));

  // 턴 · 응답 속도
  const turnTxt = turn ? `Turn ${turn}` : dim('Turn -');
  const speedTxt = speed != null ? `${speed} tok/s` : dim('- tok/s');
  parts.push(turnTxt + dim(' · ') + speedTxt);

  // 컨텍스트
  const ctx = contextSegment(d.context_window);
  if (ctx) parts.push(ctx);

  // 캐시 남은 시간 (+ 만료 알림)
  const pc = d.prompt_cache;
  if (pc && pc.caching_observed) {
    const left = pc.expires_at ? Math.floor(pc.expires_at - Date.now() / 1000) : null;
    if (!pc.warm || left == null || left <= 0) {
      parts.push(dim('Cache expired'));
    } else {
      const color = left <= CACHE_ALERT_S ? C.r : left <= CACHE_WARN_S ? C.y : C.c;
      const ttl = pc.ttl && pc.ttl !== '1h' ? dim(' ' + pc.ttl) : '';
      // 10분 넘게 남으면 분만, 그 아래는 분:초 (갱신 주기 10초라 초는 10초 단위로 바뀐다)
      const leftTxt = left > CACHE_ALERT_S ? `${Math.floor(left / 60)}m` : mmss(left);
      parts.push(`Cache ${color}${leftTxt}${C.reset}${ttl}`);
      if (sid) maybeNotify(d, sid, left);
    }
  }

  // 사용 한도 (5시간 / 7일)
  const rl = d.rate_limits || {};
  const seg = [];
  if (rl.five_hour) seg.push(limitText('5h', rl.five_hour));
  if (rl.seven_day) seg.push(limitText('7d', rl.seven_day));
  if (seg.length) parts.push(seg.join(' '));

  // 비용
  const cost = d.cost && d.cost.total_cost_usd;
  if (typeof cost === 'number') parts.push(C.c + '$' + cost.toFixed(2) + C.reset);

  // 현재 폴더 + 브랜치
  const dir = (d.workspace && d.workspace.current_dir) || d.cwd;
  if (dir) {
    let txt = dim(String(dir).split(/[\\/]/).filter(Boolean).pop());
    let br = null;
    try { br = gitBranch(String(dir)); } catch (_) {}
    if (br) txt += ' ' + branchText(br);
    parts.push(txt);
  }

  // 작업 중인 worktree: 세션 폴더는 저장소 루트인데 worktree 를 절대경로로 고치는 일이 많아서
  const wt = workTreeSegment(st.turns && st.turns.wt, d, dir);
  if (wt) parts.push(wt);

  // 머지 대기 MR
  const mr = mrSegment();
  if (mr) parts.push(mr);

  if (stateFile && JSON.stringify(st) !== before) saveState(stateFile, st);
  if (Math.random() < 0.02) cleanup();
  return parts.join(SEP);
}

// ---------- 턴 ----------

function countTurns(st, transcript, promptId) {
  const t = st.turns || { path: null, offset: 0, ids: [] };
  const ids = new Set(t.ids);
  if (transcript) {
    try {
      const size = fs.statSync(transcript).size;
      // wt 가 없는 옛 state 는 작업 worktree 를 찾으려고 한 번 처음부터 다시 읽는다
      if (t.path !== transcript || size < t.offset || t.wt === undefined) {
        t.path = transcript;
        t.offset = 0;
        t.wt = null;
        ids.clear();
      }
      if (size > t.offset) t.offset = scanPromptIds(transcript, t.offset, size, ids, t);
    } catch (_) {}
  }
  if (promptId) ids.add(promptId);
  t.ids = Array.from(ids);
  st.turns = t;
  return ids.size;
}

// [from, size) 를 읽어 promptId 와 마지막으로 손댄 worktree 이름을 모으고, 마지막 완성된 줄 끝 위치를 돌려준다.
function scanPromptIds(file, from, size, ids, t) {
  const re = /"promptId":"([0-9A-Fa-f-]{36})"/g;
  const fd = fs.openSync(file, 'r');
  let pos = from;
  let carry = Buffer.alloc(0);
  try {
    while (pos < size) {
      const len = Math.min(READ_CHUNK, size - pos);
      const buf = Buffer.alloc(len);
      const n = fs.readSync(fd, buf, 0, len, pos);
      if (n <= 0) break;
      pos += n;
      const all = carry.length ? Buffer.concat([carry, buf.subarray(0, n)]) : buf.subarray(0, n);
      const cut = all.lastIndexOf(0x0a);
      if (cut < 0) {
        carry = all;
        continue;
      }
      const text = all.toString('utf8', 0, cut);
      let m;
      while ((m = re.exec(text)) !== null) ids.add(m[1]);
      const wt = lastWorktree(text);
      if (wt) t.wt = wt;
      carry = all.subarray(cut + 1);
    }
  } finally {
    fs.closeSync(fd);
  }
  return pos - carry.length;
}

// ---------- 응답 속도 ----------

function updateSpeed(st, d) {
  const s = st.spd || {};
  const req = d.prompt_cache && d.prompt_cache.requests;
  const api = d.cost && d.cost.total_api_duration_ms;
  const usage = d.context_window && d.context_window.current_usage;
  const outTok = usage ? usage.output_tokens : null;
  if (typeof req !== 'number' || typeof api !== 'number') return s.speed != null ? s.speed : null;

  if (typeof s.req === 'number' && req === s.req + 1 && api > s.api) {
    const sec = (api - s.api) / 1000;
    if (outTok >= MIN_TOKENS && sec >= MIN_SECONDS) {
      const v = outTok / sec;
      if (v <= MAX_SPEED) s.speed = Math.round(v);
    }
  }
  // 요청 수가 그대로여도 API 시간을 따라간다: 그 사이 서브에이전트 시간이 다음 계산에 섞이지 않게.
  s.req = req;
  s.api = api;
  st.spd = s;
  return s.speed != null ? s.speed : null;
}

// ---------- 컨텍스트 / 한도 ----------

function contextSegment(cw) {
  if (!cw) return '';
  let used = cw.used_percentage;
  if (used == null && cw.context_window_size) {
    const u = cw.current_usage;
    const tok = u
      ? (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0)
      : cw.total_input_tokens;
    if (tok != null) used = (tok / cw.context_window_size) * 100;
  }
  if (used == null) return '';
  const size = cw.context_window_size ? dim(' /' + sizeText(cw.context_window_size)) : '';
  return `ctx ${pctColor(used)}${bar(used)} ${Math.round(used)}%${C.reset}${size}`;
}

function limitText(label, w) {
  return `${label} ${pctColor(w.used_percentage)}${w.used_percentage == null ? '-' : Math.round(w.used_percentage) + '%'}${C.reset}${dim(until(w.resets_at))}`;
}

const pctColor = p => (p == null ? C.dim : p >= 90 ? C.r : p >= 70 ? C.y : C.g);

function bar(p, w = 8) {
  const f = Math.max(0, Math.min(w, Math.round((p / 100) * w)));
  return '[' + '█'.repeat(f) + '░'.repeat(w - f) + ']';
}

const sizeText = n => (n >= 1e6 ? +(n / 1e6).toFixed(1) + 'M' : Math.round(n / 1000) + 'k');

function until(ts) {
  if (!ts) return '';
  const t = typeof ts === 'number' ? ts * (ts < 1e12 ? 1000 : 1) : Date.parse(ts);
  const ms = t - Date.now();
  if (!(ms > 0)) return '';
  const h = Math.floor(ms / 3.6e6);
  const m = Math.floor((ms % 3.6e6) / 6e4);
  return h >= 24 ? ` ${Math.floor(h / 24)}d${h % 24}h` : h > 0 ? ` ${h}h${m}m` : ` ${m}m`;
}

const pad2 = n => String(n).padStart(2, '0');
const mmss = s => `${pad2(Math.floor(s / 60))}:${pad2(s % 60)}`;

// ---------- 캐시 만료 알림 ----------

function maybeNotify(d, sid, left) {
  const pc = d.prompt_cache;
  if (process.platform !== 'win32' || pc.ttl !== '1h' || !pc.expires_at) return;
  const due = NOTIFY_AT_MIN.filter(min => left <= min * 60);
  if (!due.length) return;

  // 단계마다 표시 파일을 배타 생성(wx): 동시에 여러 번 돌아도 한 번만 알린다.
  let fresh = false;
  for (const min of due) if (markOnce(`${sid}-${pc.expires_at}-${min}`)) fresh = true;
  if (!fresh) return;

  const project = path.basename((d.workspace && d.workspace.project_dir) || d.cwd || '') || 'claude';
  const who = d.session_name || sid.slice(0, 8);
  const recache = pc.recache_tokens_if_cold;
  const mins = Math.ceil(left / 60);
  const message =
    `Prompt cache expires in about ${mins} min.` +
    (recache ? ` After that, the next request re-caches ${tokText(recache)} tokens.` : '');
  try {
    spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden',
        '-File', NOTIFY_PS1, '-Title', `${NAME} · ${project} · ${who}`, '-Message', message],
      { detached: true, stdio: 'ignore', windowsHide: true },
    ).unref();
  } catch (_) {}
}

function markOnce(key) {
  try {
    fs.mkdirSync(MARK_DIR, { recursive: true });
    fs.closeSync(fs.openSync(path.join(MARK_DIR, key), 'wx'));
    return true;
  } catch (_) {
    return false;
  }
}

const tokText = n => (n >= 1e6 ? +(n / 1e6).toFixed(1) + 'M' : n >= 1000 ? Math.round(n / 1000) + 'k' : String(n));

// ---------- state ----------

function loadState(file) {
  if (!file) return {};
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (_) {
    return {};
  }
}

function saveState(file, st) {
  try {
    fs.mkdirSync(STATE_DIR, { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(st));
    fs.renameSync(tmp, file);
  } catch (_) {}
}

// 사흘 넘게 안 바뀐 state·알림 표시 파일을 지운다 (실행 50번에 한 번꼴).
function cleanup() {
  const now = Date.now();
  for (const dir of [STATE_DIR, MARK_DIR]) {
    let names = [];
    try { names = fs.readdirSync(dir); } catch (_) { continue; }
    for (const name of names) {
      const p = path.join(dir, name);
      try {
        const s = fs.statSync(p);
        if (s.isFile() && now - s.mtimeMs > STALE_MS) fs.unlinkSync(p);
      } catch (_) {}
    }
  }
}

// worktree 는 .git 이 'gitdir: …' 파일이라 그 경로의 HEAD 를 읽는다
function gitBranch(dir) {
  let cur = path.resolve(dir);
  for (;;) {
    const dotGit = path.join(cur, '.git');
    let st = null;
    try { st = fs.statSync(dotGit); } catch (_) {}
    if (st) {
      let gitDir = dotGit;
      if (st.isFile()) {
        const m = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(dotGit, 'utf8'));
        if (!m) return null;
        gitDir = path.resolve(cur, m[1].trim());
      }
      const head = fs.readFileSync(path.join(gitDir, 'HEAD'), 'utf8').trim();
      const ref = /^ref:\s*refs\/heads\/(.+)$/.exec(head);
      return ref ? { name: ref[1] } : { name: head.slice(0, 7), detached: true };
    }
    const up = path.dirname(cur);
    if (up === cur) return null;
    cur = up;
  }
}

function branchText(br) {
  if (br.detached) return dim('⎇ ' + br.name);
  const name = br.name.length > BRANCH_MAX ? br.name.slice(0, BRANCH_MAX - 1) + '…' : br.name;
  return ENV_BRANCHES.has(br.name) ? C.bold + C.r + '⎇ ' + name + C.reset : C.g + '⎇ ' + name + C.reset;
}

// Claude 가 도구 호출에 쓴 경로만 본다 (도구 결과의 git worktree list 출력은 빼려고)
function lastWorktree(text) {
  const re = /\.worktrees(?:\\|\/)+([A-Za-z0-9][A-Za-z0-9._-]*)/g;
  let found = null;
  for (const line of text.split('\n')) {
    if (line.indexOf('"type":"assistant"') < 0 || line.indexOf('.worktrees') < 0) continue;
    let m;
    while ((m = re.exec(line)) !== null) found = m[1];
  }
  return found;
}

// 지워진 worktree(머지 후 정리)나 세션 폴더가 이미 그 worktree 면 보이지 않는다
function workTreeSegment(name, d, dir) {
  if (!name) return null;
  const starts = [d.workspace && d.workspace.project_dir, dir].filter(Boolean).map(String);
  for (const s of starts) {
    let cur = path.resolve(s);
    for (;;) {
      const wtPath = path.join(cur, '.worktrees', name);
      if (fs.existsSync(wtPath)) {
        if (dir && path.resolve(String(dir)).toLowerCase().startsWith(wtPath.toLowerCase())) return null;
        let br = null;
        try { br = gitBranch(wtPath); } catch (_) {}
        return C.c + 'WT ' + name + C.reset + (br ? ' ' + branchText(br) : '') + wtStatText(name, wtPath);
      }
      const up = path.dirname(cur);
      if (up === cur) break;
      cur = up;
    }
  }
  return null;
}

// 강도가 높을수록 토큰을 많이 쓰니 색을 올린다. ultracode 는 입력에 없어 표시 못 한다
function effortText(d) {
  const lv = d.effort && d.effort.level;
  let txt = '';
  if (lv) {
    const color = { xhigh: C.y, max: C.bold + C.y }[lv] || (lv === 'high' ? '' : C.dim);
    txt = dim(' · ') + color + lv + C.reset;
  }
  if (d.thinking && d.thinking.enabled === false) txt += dim(' think off');
  return txt;
}

// ---------- 백그라운드 갱신 캐시 (MR·worktree git 상태) ----------

function cacheFile(key) {
  return path.join(STATE_DIR, 'cache-' + key.replace(/[^A-Za-z0-9._-]/g, '_') + '.json');
}

// 캐시를 돌려주고, 오래됐으면 갱신 프로세스를 하나만 띄운다 (세션이 여럿이어도 잠금 파일로 한 번)
function readCache(key, ttl, args) {
  const file = cacheFile(key);
  let c = null;
  try { c = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) {}
  if (!c || Date.now() - (c.at || 0) > ttl) {
    const lock = file + '.lock';
    try {
      try {
        if (Date.now() - fs.statSync(lock).mtimeMs > LOCK_STALE_MS) fs.unlinkSync(lock);
      } catch (_) {}
      fs.mkdirSync(STATE_DIR, { recursive: true });
      fs.closeSync(fs.openSync(lock, 'wx'));
      spawn(process.execPath, [__filename, '--refresh', ...args],
        { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    } catch (_) {}
  }
  return c;
}

function loadConfig(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) || {}; } catch (_) { return {}; }
}

function runRefresh(kind, arg) {
  const { execFileSync } = require('child_process');
  const run = (cmd, argv, cwd) => execFileSync(cmd, argv,
    { cwd, encoding: 'utf8', timeout: 30000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
  const key = kind === 'mr' ? 'mr' : kind === 'wt' && arg ? 'wt-' + path.basename(arg) : null;
  if (!key) return;
  let data;
  try {
    if (kind === 'mr') {
      if (!MR_REPOS.length) return;
      let me = null;
      try { me = JSON.parse(run('glab', ['api', 'user'], MR_REPOS[0][1])).username; } catch (_) {}
      data = { me, repos: [] };
      for (const [label, repo] of MR_REPOS) {
        const list = JSON.parse(run('glab', ['api', 'projects/:id/merge_requests?state=opened&per_page=50'], repo));
        data.repos.push({
          label,
          mrs: list.map(m => ({ iid: m.iid, mine: !!me && m.author && m.author.username === me, draft: !!m.draft })),
        });
      }
    } else {
      const git = argv => run('git', ['--no-optional-locks', '-C', arg, ...argv]).trim();
      const n = argv => { try { return parseInt(git(argv), 10) || 0; } catch (_) { return null; } };
      const status = git(['status', '--porcelain']);
      data = {
        dirty: status ? status.split('\n').length : 0,
        ahead: n(['rev-list', '--count', '@{u}..HEAD']),
        behind: n(['rev-list', '--count', 'HEAD..origin/' + BASE_BRANCH]),
      };
    }
    data.at = Date.now();
    saveState(cacheFile(key), data);
  } finally {
    try { fs.unlinkSync(cacheFile(key) + '.lock'); } catch (_) {}
  }
}

// ●미커밋 ↑푸시 안 한 커밋(upstream 없으면 ↑?) ↓기준 브랜치보다 뒤처짐 — 마지막 fetch 기준
function wtStatText(name, wtPath) {
  const c = readCache('wt-' + name, WT_TTL_MS, ['wt', wtPath]);
  if (!c) return '';
  const seg = [];
  if (c.dirty) seg.push(C.y + '●' + c.dirty + C.reset);
  if (c.ahead == null) seg.push(dim('↑?'));
  else if (c.ahead) seg.push(C.c + '↑' + c.ahead + C.reset);
  if (c.behind) seg.push(C.y + '↓' + c.behind + C.reset);
  return seg.length ? ' ' + seg.join(' ') : '';
}

// 내 MR 은 번호로, 팀원 MR 은 개수만. 하나도 없으면 숨긴다
function mrSegment() {
  if (!MR_REPOS.length) return null;
  const c = readCache('mr', MR_TTL_MS, ['mr']);
  if (!c || !c.repos) return null;
  const mine = [];
  let team = 0;
  for (const r of c.repos) {
    const my = r.mrs.filter(m => m.mine);
    team += r.mrs.length - my.length;
    if (!my.length) continue;
    const shown = my.slice(0, MR_SHOW_MAX).map(m => (m.draft ? dim('!' + m.iid) : '!' + m.iid)).join(' ');
    mine.push(r.label + ' ' + shown + (my.length > MR_SHOW_MAX ? dim(' +' + (my.length - MR_SHOW_MAX)) : ''));
  }
  if (!mine.length && !team) return null;
  return C.m + 'MR' + C.reset + ' ' + (mine.length ? mine.join(dim(' · ')) : dim('-')) + (team ? dim(` (+팀 ${team})`) : '');
}
