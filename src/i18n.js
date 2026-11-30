// Words on screen in Chinese, English or Japanese, for the window and the fireplace. The language is
// ?lang=zh|en|ja, else the one chosen last time, else the browser's. Elements carry data-i18n (their
// text) and data-i18n-title (their tooltip) with a key from the table below.

const SUPPORTED = ['zh', 'en', 'ja'];
function pick() {
  const q = new URLSearchParams(location.search).get('lang');
  if (SUPPORTED.includes(q)) {
    try { localStorage.setItem('lang', q); } catch (_) { /* private mode */ }
    return q;
  }
  try {
    const s = localStorage.getItem('lang');
    if (SUPPORTED.includes(s)) return s;
  } catch (_) { /* no storage */ }
  for (const l of navigator.languages || [navigator.language || '']) {
    const k = String(l).toLowerCase().slice(0, 2);
    if (SUPPORTED.includes(k)) return k;
  }
  return 'en';
}
export const LANG = pick();

const T = {
  // ---- the window
  'win.title': ['雾窗', 'Fog Window', '曇り窓'],
  'win.hint': ['用手指在玻璃上画 · 按住空格呵气，鼠标挪到哪呵到哪 · R 重新起雾',
    'Draw on the glass · hold Space to breathe where the pointer is · R fogs it up again',
    'ガラスに指で描く · スペース長押しで息を吹きかける（マウスの位置に） · R でまた曇らせる'],
  'win.hintTouch': ['用手指在玻璃上画 · 长按呵气，按住不放可以挪动',
    'Draw on the glass with a finger · long-press to breathe, and slide to move it',
    'ガラスに指で描く · 長押しで息、そのまま指を動かすと移動'],
  'win.breath': ['呵气', 'Breathe', '息'],
  'win.views': ['换景', 'View', '景色'],
  'win.viewsT': ['窗外的景色', 'The view outside', '窓の外の景色'],
  'win.share': ['分享', 'Share', '共有'],
  'win.shareT': ['截图分享你的窗户', 'Save or share a picture of your window', '窓の画像を保存・共有'],
  'win.fire': ['壁炉', 'Fireplace', '暖炉'],
  'win.games': ['小游戏', 'Games', 'ゲーム'],
  'win.gamesT': ['Matsuri：同一作者做的小游戏', 'Matsuri: little games by the same maker', 'Matsuri：同じ作者のミニゲーム'],
  'win.moreGames': ['更多小游戏', 'More little games', 'ミニゲームも'],
  'feedback': ['反馈', 'Feedback', '感想'],
  'source': ['源码', 'Source', 'ソース'],
  'sourceT': ['GitHub 上的源码，欢迎贡献', 'Source on GitHub', 'GitHub のソースコード'],
  'full': ['全屏', 'Fullscreen', '全画面'],
  'fullT': ['全屏 (F)', 'Fullscreen (F)', '全画面 (F)'],
  'fullExit': ['退出全屏', 'Exit fullscreen', '全画面を終了'],
  'win.reset': ['复原', 'Refog', 'リセット'],
  'win.resetT': ['让整块玻璃重新起雾 (R)', 'Fog the whole pane up again (R)', 'ガラス全体をまた曇らせる (R)'],
  'win.drop': ['松开，换成这张照片', 'Drop to put this photo outside', 'ドロップしてこの写真を窓の外に'],
  'win.own': ['你的照片', 'Your photo', 'あなたの写真'],
  'win.pick': ['＋<br>自己的照片', '＋<br>Your own photo', '＋<br>自分の写真'],
  'win.outside': ['窗外', 'Outside', '外は'],
  'wx.snow': ['下雪', 'Snow', '雪'],
  'wx.rain': ['下雨', 'Rain', '雨'],
  'wx.clear': ['不下', 'Dry', 'なし'],
  'win.ownSet': ['窗外换成了你的照片 · 照片只留在这台设备的浏览器里，不会上传',
    'Your photo is outside now · it stays in this browser and is never uploaded',
    'あなたの写真を窓の外に · 写真はこのブラウザの中だけに保存され、アップロードされません'],
  'win.ownSetCloud': ['窗外换成了你的照片 · 已存进你的账号，换设备登录也在',
    'Your photo is outside now · kept with your account, on every device you sign in on',
    'あなたの写真を窓の外に · アカウントに保存され、どの端末でも表示されます'],
  'acct.in': ['登录', 'Sign in', 'ログイン'],
  'acct.inT': ['用 Google 登录，你的窗户跟着账号走', 'Sign in with Google to keep your window on every device', 'Google でログインすると、どの端末でも同じ窓に'],
  'acct.why': ['登录后，你画的窗户和自己的照片会存到云端，手机和电脑登录同一个账号，看到的是同一扇窗户。不登录的话，一切只留在这个浏览器里。',
    'Signed in, your window (and your own photo, if it is the view) is kept online, so your phone and your computer show the same pane. Signed out, everything stays in this browser.',
    'ログインすると、描いた窓と自分の写真がクラウドに保存され、スマホでもパソコンでも同じ窓になります。ログインしなければ、すべてこのブラウザの中だけです。'],
  'acct.on': ['你的窗户会存到云端，换设备登录还是这一扇。', 'Your window is kept online: sign in anywhere and it is there.', '窓はクラウドに保存されます。どの端末でもこの窓です。'],
  'acct.out': ['退出登录', 'Sign out', 'ログアウト'],
  'acct.del': ['删除云端数据', 'Delete my data online', 'クラウドのデータを削除'],
  'acct.delSure': ['再点一次，确认删除', 'Tap again to delete', 'もう一度押すと削除'],
  'acct.deleted': ['云端的窗户和照片已删除 · 这台设备上的还在', 'Your window and photo online are deleted · the ones on this device stay', 'クラウドの窓と写真を削除しました · この端末のものは残ります'],
  'acct.hello': ['已登录 · 你的窗户会跟着账号走', 'Signed in · your window goes with your account now', 'ログインしました · 窓はアカウントと一緒に'],
  'acct.back': ['你在别的设备上的窗户回来了', 'Bringing back your window from your other device', '別の端末の窓を呼び戻しています'],
  'acct.failed': ['登录没成功，稍后再试', 'Sign-in did not work, try again later', 'ログインできませんでした。後でもう一度'],
  'acct.noGoogle': ['连不上 Google，稍后再试', 'Could not reach Google, try again later', 'Google に接続できません。後でもう一度'],
  'win.ownBad': ['这张图片打不开，换一张试试', 'That image could not be opened, try another', 'この画像は開けません。別の画像を試してください'],
  'win.saved': ['截图已保存 · 分享时带上 fog.liko.page', 'Picture saved · fog.liko.page', '画像を保存しました · fog.liko.page'],
  'sh.share': ['分享…', 'Share…', '共有…'],
  'sh.save': ['保存图片', 'Save image', '画像を保存'],
  'sh.copy': ['复制图片', 'Copy image', '画像をコピー'],
  'sh.link': ['复制链接', 'Copy link', 'リンクをコピー'],
  'sh.savedOk': ['已保存', 'Saved', '保存しました'],
  'sh.copiedOk': ['已复制', 'Copied', 'コピーしました'],
  'sh.linkOk': ['链接已复制', 'Link copied', 'リンクをコピーしました'],
  'sh.text': ['我在雾窗上画了点东西', 'I drew on a fogged window', '曇り窓に描いてみた'],
  'sh.ownNote': ['链接打开的是雾窗，不含你自己的照片', 'The link opens the window, not your own photo', 'リンクは曇り窓を開きます（あなたの写真は含まれません）'],
  'glNo': ['无法创建 WebGL2 上下文', 'WebGL2 is not available', 'WebGL2 を利用できません'],
  'glFloat': ['此设备不支持浮点渲染目标', 'This device has no float render targets', 'この端末は浮動小数点レンダーターゲットに対応していません'],
  // views (by id)
  'v.square': ['楚格广场', 'Zug square', 'ツークの広場'],
  'v.schoeckingen': ['舍金根老街', 'Schöckingen', 'シェッキンゲン'],
  'v.copenhagen': ['哥本哈根落雪', 'Copenhagen snowfall', 'コペンハーゲンの雪'],
  'v.tallinn': ['塔林圣诞集市', 'Tallinn Christmas market', 'タリンのクリスマス市'],
  'v.ginzan': ['银山温泉', 'Ginzan Onsen', '銀山温泉'],
  'v.amsterdam': ['阿姆斯特丹运河', 'Amsterdam canal', 'アムステルダムの運河'],
  'v.cabin': ['林中小屋', 'Cabin in the woods', '森の小屋'],
  'v.shirakawago': ['白川乡合掌村', 'Shirakawa-go', '白川郷'],
  'v.quebec-park': ['魁北克雪夜公园', 'Quebec park at night', 'ケベックの雪の公園'],
  'v.quebec-street': ['魁北克雪巷', 'Quebec snowy street', 'ケベックの雪の路地'],
  'v.bergen': ['卑尔根港湾', 'Bergen harbour', 'ベルゲンの港'],
  'v.riga': ['里加黑头宫', 'Riga, House of the Blackheads', 'リガ・ブラックヘッドの会館'],
  'v.otaru': ['小樽雪灯之路', 'Otaru snow lights', '小樽雪あかりの路'],
  'v.asakusa': ['浅草雨夜', 'Asakusa in the rain', '雨の浅草'],
  'v.annecy': ['安纳西运河', 'Annecy canal', 'アヌシーの運河'],
  // ---- the fireplace
  'fire.title': ['客厅的壁炉', 'Fireplace', '居間の暖炉'],
  'fire.hint': ['从柴篮里拖木柴到火上 · 拖动拨火 · 按住吹气 · 滚轮或双指缩放',
    'Drag logs from the basket onto the fire · drag to poke · hold to blow · scroll or pinch to zoom',
    'かごから薪を火へドラッグ · ドラッグで火かき · 長押しで息を吹く · ホイールかピンチでズーム'],
  'fire.light': ['点火', 'Light', '火をつける'],
  'fire.lightT': ['点火 (K)', 'Light the fire (K)', '火をつける (K)'],
  'fire.add': ['添柴', 'Add a log', '薪をくべる'],
  'fire.addT': ['添柴 (L)', 'Add a log (L)', '薪をくべる (L)'],
  'fire.sound': ['声音', 'Sound', '音'],
  'fire.soundT': ['声音 (M)', 'Sound (M)', '音 (M)'],
  'fire.view': ['远近', 'Near / far', '遠近'],
  'fire.style': ['款式', 'Style', 'スタイル'],
  'fire.styleT': ['壁炉款式', 'Fireplace style', '暖炉のスタイル'],
  'fire.window': ['雾窗', 'Fog Window', '曇り窓'],
  'fire.out': ['火灭了 · 从柴篮里拖几根木柴进来，再点火', 'The fire is out · drag a few logs in from the basket, then light it',
    '火が消えました · かごから薪を何本か入れて、火をつけてください'],
  'fire.place': ['移到火上松手放下', 'move it over the fire and let go', '火の上で放す'],
  'st.classic': ['经典', 'Classic', 'クラシック'],
  'st.stone': ['石砌', 'Stone', '石積み'],
  'st.marble': ['大理石', 'Marble', '大理石'],
  'st.modern': ['现代', 'Modern', 'モダン'],
  'wood.pine': ['松木', 'Pine', '松'],
  'wood.pineN': ['易燃，火大，噼啪多，烧得快', 'catches easily, big crackling flames, burns fast', '燃えやすく、炎が大きく、よくはぜ、早く燃え尽きる'],
  'wood.oak': ['橡木', 'Oak', 'オーク'],
  'wood.oakN': ['难点着，火稳，烧得久，炭火旺', 'slow to catch, steady, burns long into deep embers', '火がつきにくいが、安定して長く燃え、熾火が強い'],
  'wood.birch': ['桦木', 'Birch', '白樺'],
  'wood.birchN': ['树皮一点就着，火苗亮', 'the bark lights at once, bright flames', '樹皮がすぐ燃え、炎が明るい'],
  'sep': ['：', ': ', '：'],
};

const I = SUPPORTED.indexOf(LANG);
export function t(key) {
  const e = T[key];
  return e ? e[I] : key;
}

// fill in every element marked with data-i18n / data-i18n-title / data-i18n-html
export function applyStatic(root = document) {
  document.documentElement.lang = LANG === 'zh' ? 'zh-CN' : LANG;
  for (const el of root.querySelectorAll('[data-i18n]')) el.textContent = t(el.dataset.i18n);
  for (const el of root.querySelectorAll('[data-i18n-title]')) el.title = t(el.dataset.i18nTitle);
}

// A small 中 / EN / 日 button in the top bar with a menu of the three; a choice is kept and the page
// reloads in that language (a ?lang= in the address is dropped so the choice wins).
const NAMES = { zh: '中文', en: 'English', ja: '日本語' };
const SHORT = { zh: '中', en: 'EN', ja: '日' };
export function langSwitch() {
  const links = document.getElementById('links');
  if (!links) return;
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.id = 'lang';
  btn.title = 'Language / 语言 / 言語';
  btn.textContent = SHORT[LANG];
  // after 源码, before the account button (always last)
  links.insertBefore(btn, document.getElementById('acct'));
  const menu = document.createElement('div');
  menu.className = 'menu';
  menu.id = 'langs';
  menu.hidden = true;
  menu.innerHTML = SUPPORTED.map((k) => `<button type="button" data-lang="${k}" class="${k === LANG ? 'on' : ''}" lang="${k}">${NAMES[k]}</button>`).join('');
  document.body.appendChild(menu);
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    for (const m of document.querySelectorAll('.menu')) if (m !== menu) m.hidden = true;
    menu.hidden = !menu.hidden;
  });
  document.addEventListener('pointerdown', (e) => { if (!menu.hidden && !menu.contains(e.target) && e.target !== btn) menu.hidden = true; });
  menu.addEventListener('click', (e) => {
    const k = e.target.dataset && e.target.dataset.lang;
    if (!k) return;
    menu.hidden = true;
    if (k === LANG) return;
    try { localStorage.setItem('lang', k); } catch (_) { /* private mode: the address carries it */ }
    const u = new URL(location.href);
    u.searchParams.set('lang', k);
    location.replace(u);
  });
}
