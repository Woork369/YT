/* Необязательный вход в Google: лайки, подписки и загрузка видео через официальный YouTube Data API v3. */
const G = (() => {
  const API = 'https://www.googleapis.com/youtube/v3/';
  const SCOPE = 'https://www.googleapis.com/auth/youtube.force-ssl https://www.googleapis.com/auth/youtube.upload';
  let token = sessionStorage.getItem('yt.tok') || '';
  let exp = Number(sessionStorage.getItem('yt.exp') || 0);
  const on = () => !!token && Date.now() < exp;

  function load() {
    if (window.google && google.accounts) return;
    if (document.getElementById('gsi')) return;
    const s = document.createElement('script');
    s.id = 'gsi';
    s.src = 'https://accounts.google.com/gsi/client';
    s.onerror = () => s.remove();
    document.head.appendChild(s);
  }

  function login() {
    const id = Store.setting('cid');
    if (!id) return toast('Сначала вставьте Client ID и нажмите «Сохранить»');
    if (!(window.google && google.accounts)) { load(); return toast('Google ещё загружается, нажмите ещё раз'); }
    google.accounts.oauth2.initTokenClient({
      client_id: id, scope: SCOPE, prompt: 'select_account',
      callback: (r) => {
        if (!r.access_token) return toast('Вход не выполнен');
        token = r.access_token;
        exp = Date.now() + (Number(r.expires_in) - 60) * 1000;
        sessionStorage.setItem('yt.tok', token);
        sessionStorage.setItem('yt.exp', exp);
        toast('Вы вошли в Google');
        route();
      },
    }).requestAccessToken();
  }

  function logout() {
    if (token && window.google) google.accounts.oauth2.revoke(token, () => {});
    token = ''; exp = 0;
    sessionStorage.removeItem('yt.tok');
    sessionStorage.removeItem('yt.exp');
    route();
  }

  async function call(path, opt = {}) {
    const r = await fetch(API + path, { ...opt, headers: { Authorization: 'Bearer ' + token, ...opt.headers } });
    const d = r.status === 204 ? {} : await r.json().catch(() => ({}));
    if (!r.ok) throw new Error((d.error && d.error.message) || 'HTTP ' + r.status);
    return d;
  }

  /** Выполнить действие в настоящем аккаунте. Без входа клон работает как раньше. */
  async function sync(fn) {
    if (!token) return;
    if (!on()) return toast('Вход истёк: войдите снова в настройках');
    try { await fn(); } catch (e) { toast('YouTube: ' + e.message); }
  }

  const rate = (id, rating) => sync(() => call(`videos/rate?id=${id}&rating=${rating}`, { method: 'POST' }));

  const subscribe = (channelId, yes) => sync(async () => {
    const d = await call(`subscriptions?part=id&mine=true&forChannelId=${channelId}`);
    const old = d.items && d.items[0];
    if (yes && !old) {
      await call('subscriptions?part=snippet', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ snippet: { resourceId: { kind: 'youtube#channel', channelId } } }),
      });
    } else if (!yes && old) await call('subscriptions?id=' + old.id, { method: 'DELETE' });
  });

  /** Перенести в клон последние 50 лайков и 50 подписок из настоящего аккаунта. */
  const pull = () => {
    if (!on()) return toast('Сначала войдите в Google');
    return sync(async () => {
      const [v, s] = await Promise.all([
        call('videos?part=snippet&myRating=like&maxResults=50'),
        call('subscriptions?part=snippet&mine=true&maxResults=50'),
      ]);
      (v.items || []).reverse().forEach((x) => {
        if (!Store.has('liked', x.id)) Store.push('liked', { id: x.id, title: x.snippet.title, uploader: x.snippet.channelTitle, uploaderId: x.snippet.channelId }, 500);
      });
      (s.items || []).forEach((x) => {
        const id = x.snippet.resourceId.channelId;
        if (!Store.has('subs', id)) Store.push('subs', { id, name: x.snippet.title, avatar: (x.snippet.thumbnails.default || {}).url || '' }, 500);
      });
      toast('Лайки и подписки перенесены');
    });
  };

  let busy = false;
  async function upload() {
    const file = $('#upFile').files[0], title = $('#upTitle').value.trim();
    if (!on()) return toast('Сначала войдите в Google');
    if (!file || !title) return toast('Выберите видео и напишите название');
    if (busy) return toast('Видео уже загружается');
    busy = true;
    toast('Загрузка началась, не закрывайте вкладку');
    try {
      const ch = await call('channels?part=id&mine=true');
      if (!ch.items || !ch.items.length) return toast('У аккаунта нет канала: нажмите «Создать канал»');
      const start = await fetch('https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          snippet: { title, description: $('#upDesc').value },
          status: { privacyStatus: $('#upPriv').value, selfDeclaredMadeForKids: $('#upKids').checked },
        }),
      });
      const url = start.headers.get('Location');
      if (!start.ok || !url) throw new Error('HTTP ' + start.status);
      const res = await fetch(url, { method: 'PUT', body: file });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      toast('Видео загружено на ваш канал');
    } catch (e) {
      toast('Не удалось загрузить: ' + e.message);
    } finally {
      busy = false;
    }
  }

  /** Блок для экрана настроек. */
  function html() {
    load();
    return `<h4>Аккаунт YouTube (необязательно)</h4>
    <label>Google OAuth Client ID<input id="setCid" type="text" value="${esc(Store.setting('cid'))}"></label>
    <div class="chips wrap"><button class="chip" data-act="gsave">Сохранить</button>
    <button class="chip" data-act="${on() ? 'glogout' : 'glogin'}">${on() ? 'Выйти' : 'Войти через Google'}</button>
    ${on() ? '<button class="chip" data-act="gpull">Перенести лайки и подписки</button>' : ''}
    <a class="chip" href="https://www.youtube.com/create_channel" target="_blank" rel="noopener">Создать канал</a></div>
    ${on() ? `<h4>Загрузить видео</h4>
    <label>Файл<input id="upFile" type="file" accept="video/*"></label>
    <label>Название<input id="upTitle" type="text" maxlength="100"></label>
    <label>Описание<input id="upDesc" type="text"></label>
    <label>Доступ<select id="upPriv"><option value="private">Личное</option><option value="unlisted">По ссылке</option><option value="public">Открытое</option></select></label>
    <label><input id="upKids" type="checkbox"> Видео для детей</label>
    <button class="btn" data-act="gupload">Загрузить</button>` : ''}`;
  }

  return { html, login, logout, pull, upload, rate, subscribe };
})();
