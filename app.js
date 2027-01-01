// ============================================================
// Список публичных инстансов Piped (без API-ключей)
// ============================================================
const PIPED_INSTANCES = [
  'https://pipedapi.kavin.rocks',
  'https://pipedapi.adminforge.de',
  'https://api.piped.private.coffee',
  'https://pipedapi.reallyaweso.me',
  'https://pipedapi.drgns.space',
  'https://pipedapi.leptons.xyz',
  'https://pipedapi.ducks.party',
];

// ============================================================
// Список публичных инстансов Invidious (запасной вариант)
// ============================================================
const INVIDIOUS_INSTANCES = [
  'https://inv.nadeko.net',
  'https://invidious.nerdvpn.de',
  'https://yewtu.be',
  'https://invidious.privacyredirect.com',
];

// ============================================================
// CORS-прокси (на случай, если инстанс не отдаёт CORS-заголовки)
// ============================================================
const CORS_PROXIES = [
  (url) => `https://corsproxy.io/?url=${encodeURIComponent(url)}`,
  (url) => `https://api.allorigins.win/raw?url=${encodeURIComponent(url)}`,
];

// ============================================================
// Утилита: fetch с таймаутом
// ============================================================
async function fetchJsonWithTimeout(url, timeout = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const res = await fetch(url, { signal: controller.signal });
    clearTimeout(timer);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } catch (e) {
    clearTimeout(timer);
    throw e;
  }
}

// fetch через CORS-прокси (фолбэк)
async function fetchJsonViaCorsProxy(url, timeout = 10000) {
  let lastErr;
  for (const wrap of CORS_PROXIES) {
    try {
      return await fetchJsonWithTimeout(wrap(url), timeout);
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || new Error('CORS proxy failed');
}

// Универсальный fetch: сначала напрямую, потом через CORS-прокси
async function robustFetch(url, timeout = 8000) {
  try {
    return await fetchJsonWithTimeout(url, timeout);
  } catch (directErr) {
    try {
      return await fetchJsonViaCorsProxy(url, timeout + 4000);
    } catch (proxyErr) {
      throw directErr;
    }
  }
}

// ============================================================
// Извлекаем videoId из разных форматов URL
// ============================================================
function extractVideoId(url) {
  if (!url) return null;
  const patterns = [
    /[?&]v=([a-zA-Z0-9_-]{11})/,
    /youtu\.be\/([a-zA-Z0-9_-]{11})/,
    /\/embed\/([a-zA-Z0-9_-]{11})/,
    /\/shorts\/([a-zA-Z0-9_-]{11})/,
  ];
  for (const p of patterns) {
    const m = url.match(p);
    if (m) return m[1];
  }
  return null;
}

// ============================================================
// Форматирование длительности
// ============================================================
function formatDuration(sec) {
  if (!sec || sec < 0) return '';
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.floor(sec % 60);
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${m}:${String(s).padStart(2, '0')}`;
}

// ============================================================
// Поиск через Piped
// ============================================================
async function searchPiped(query, instance) {
  const url = `${instance}/search?q=${encodeURIComponent(query)}&filter=videos`;
  const data = await robustFetch(url, 7000);
  if (!data || !Array.isArray(data.items)) throw new Error('Invalid Piped response');
  return data.items
    .filter((item) => item.url && item.type === 'stream')
    .map((item) => {
      const videoId = extractVideoId(item.url);
      return {
        videoId,
        title: item.title || 'Без названия',
        channel: item.uploaderName || 'Неизвестный канал',
        thumbnail:
          item.thumbnail || `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`,
        duration: item.duration || 0,
      };
    })
    .filter((v) => v.videoId);
}

// ============================================================
// Поиск через Invidious
// ============================================================
async function searchInvidious(query, instance) {
  const url = `${instance}/api/v1/search?q=${encodeURIComponent(query)}&type=video`;
  const data = await robustFetch(url, 7000);
  if (!Array.isArray(data)) throw new Error('Invalid Invidious response');
  return data
    .filter((item) => item.videoId)
    .map((item) => ({
      videoId: item.videoId,
      title: item.title || 'Без названия',
      channel: item.author || 'Неизвестный канал',
      thumbnail:
        item.videoThumbnails?.[0]?.url ||
        `https://i.ytimg.com/vi/${item.videoId}/mqdefault.jpg`,
      duration: item.lengthSeconds || 0,
    }));
}

// ============================================================
// Поиск по всем инстансам (перебор)
// ============================================================
async function searchVideos(query) {
  // Сначала Piped
  for (const instance of PIPED_INSTANCES) {
    try {
      const results = await searchPiped(query, instance);
      if (results.length > 0) {
        console.log(`✅ Поиск выполнен через Piped: ${instance}`);
        return results;
      }
    } catch (e) {
      console.warn(`Piped ${instance} не сработал:`, e.message);
    }
  }
  // Потом Invidious
  for (const instance of INVIDIOUS_INSTANCES) {
    try {
      const results = await searchInvidious(query, instance);
      if (results.length > 0) {
        console.log(`✅ Поиск выполнен через Invidious: ${instance}`);
        return results;
      }
    } catch (e) {
      console.warn(`Invidious ${instance} не сработал:`, e.message);
    }
  }
  throw new Error(
    'Не удалось найти видео ни через один публичный инстанс. Попробуйте позже.'
  );
}

// ============================================================
// Получение видеопотока через Piped
// ============================================================
async function getPipedStream(videoId, instance) {
  const url = `${instance}/streams/${videoId}`;
  const data = await robustFetch(url, 10000);
  if (!data) throw new Error('Empty response');

  // 1) HLS — самый надёжный вариант, работает через hls.js
  if (data.hls) {
    return { url: data.hls, type: 'hls' };
  }

  // 2) Muxed MP4 (video+audio в одном файле)
  if (Array.isArray(data.videoStreams)) {
    const muxed = data.videoStreams
      .filter((s) => s.url && !s.videoOnly && s.mimeType && s.mimeType.includes('mp4'))
      .sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0));

    if (muxed.length > 0) {
      return { url: muxed[0].url, type: 'mp4' };
    }

    // 3) Любой видео-стрим (может быть без звука)
    const anyStream = data.videoStreams.find((s) => s.url);
    if (anyStream) {
      return { url: anyStream.url, type: 'mp4' };
    }
  }

  throw new Error('Не найдено ни одного потока в ответе Piped');
}

// ============================================================
// Получение видеопотока через Invidious
// ============================================================
async function getInvidiousStream(videoId, instance) {
  const url = `${instance}/api/v1/videos/${videoId}`;
  const data = await robustFetch(url, 10000);
  if (!data) throw new Error('Empty response');

  // formatStreams — это muxed MP4
  if (Array.isArray(data.formatStreams)) {
    const mp4 = data.formatStreams
      .filter((s) => s.url)
      .sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0));
    if (mp4.length > 0) {
      return { url: mp4[0].url, type: 'mp4' };
    }
  }

  throw new Error('Не найдено потоков в ответе Invidious');
}

// ============================================================
// Получение потока по videoId (перебор инстансов)
// ============================================================
async function getStream(videoId) {
  // Сначала Piped
  for (const instance of PIPED_INSTANCES) {
    try {
      const stream = await getPipedStream(videoId, instance);
      console.log(`✅ Поток получен через Piped: ${instance}`);
      return { ...stream, source: `Piped (${new URL(instance).hostname})` };
    } catch (e) {
      console.warn(`Piped ${instance} не отдал поток:`, e.message);
    }
  }

  // Потом Invidious
  for (const instance of INVIDIOUS_INSTANCES) {
    try {
      const stream = await getInvidiousStream(videoId, instance);
      console.log(`✅ Поток получен через Invidious: ${instance}`);
      return { ...stream, source: `Invidious (${new URL(instance).hostname})` };
    } catch (e) {
      console.warn(`Invidious ${instance} не отдал поток:`, e.message);
    }
  }

  throw new Error('Не удалось получить видеопоток ни через один инстанс.');
}

// ============================================================
// Воспроизведение потока
// ============================================================
let _hls = null;

function playStream(stream) {
  const video = document.getElementById('videoPlayer');

  // Убираем предыдущий HLS
  if (_hls) {
    _hls.destroy();
    _hls = null;
  }
  video.src = '';
  video.load();

  if (stream.type === 'hls') {
    if (window.Hls && Hls.isSupported()) {
      _hls = new Hls({
        enableWorker: true,
        lowLatencyMode: false,
      });
      _hls.loadSource(stream.url);
      _hls.attachMedia(video);
      _hls.on(Hls.Events.ERROR, (event, data) => {
        if (!data.fatal) return;
        if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
          _hls.startLoad();
        } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
          _hls.recoverMediaError();
        } else {
          _hls.destroy();
          _hls = null;
        }
      });
    } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
      video.src = stream.url;
    } else {
      throw new Error('HLS не поддерживается вашим браузером');
    }
  } else {
    video.src = stream.url;
  }

  video.play().catch((e) => console.warn('Автовоспроизведение заблокировано:', e.message));
}

// ============================================================
// UI
// ============================================================
const searchInput = document.getElementById('searchInput');
const searchBtn = document.getElementById('searchBtn');
const statusEl = document.getElementById('status');
const resultsEl = document.getElementById('results');
const playerEl = document.getElementById('player');
const videoTitleEl = document.getElementById('videoTitle');
const videoChannelEl = document.getElementById('videoChannel');
const videoSourceEl = document.getElementById('videoSource');

function setStatus(text, type = '') {
  statusEl.textContent = text;
  statusEl.className = 'active ' + type;
}

function clearStatus() {
  statusEl.textContent = '';
  statusEl.className = '';
}

function renderResults(videos) {
  resultsEl.innerHTML = '';
  videos.forEach((v) => {
    const card = document.createElement('div');
    card.className = 'video-card';
    const dur = formatDuration(v.duration);
    card.innerHTML = `
      <img src="${v.thumbnail}" alt="" loading="lazy" onerror="this.style.opacity=0.3">
      ${dur ? `<span class="duration">${dur}</span>` : ''}
      <div class="info">
        <div class="title">${escapeHtml(v.title)}</div>
        <div class="channel">${escapeHtml(v.channel)}</div>
      </div>
    `;
    card.addEventListener('click', () => handlePlay(v));
    resultsEl.appendChild(card);
  });
}

function escapeHtml(s) {
  if (!s) return '';
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

async function handlePlay(video) {
  playerEl.classList.add('active');
  videoTitleEl.textContent = video.title;
  videoChannelEl.textContent = video.channel;
  videoSourceEl.textContent = 'Получаем поток через прокси...';
  playerEl.scrollIntoView({ behavior: 'smooth', block: 'start' });

  try {
    const stream = await getStream(video.videoId);
    playStream(stream);
    videoSourceEl.textContent = `✅ Источник: ${stream.source}`;
    clearStatus();
  } catch (err) {
    videoSourceEl.textContent = `❌ ${err.message}`;
    setStatus(`Ошибка воспроизведения: ${err.message}`, 'error');
  }
}

// ============================================================
// Обработчик поиска
// ============================================================
searchBtn.addEventListener('click', async () => {
  const q = searchInput.value.trim();
  if (!q) return;

  searchBtn.disabled = true;
  setStatus('🔍 Ищем видео...', '');
  resultsEl.innerHTML = '';
  playerEl.classList.remove('active');
  if (_hls) {
    _hls.destroy();
    _hls = null;
  }

  try {
    const videos = await searchVideos(q);
    if (!videos.length) {
      setStatus('Ничего не найдено. Попробуйте другой запрос.', '');
    } else {
      setStatus(`✅ Найдено видео: ${videos.length}`, 'success');
      renderResults(videos);
    }
  } catch (err) {
    setStatus(`❌ Ошибка поиска: ${err.message}`, 'error');
  } finally {
    searchBtn.disabled = false;
  }
});

searchInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') searchBtn.click();
});
