/**
 * 拿在手上的卡帶用的大封面：替現有的小封面找出「同一張圖」的高解析版本，輸出到 public/assets/covers-large/。
 * 現有的 240×320 小封面完全不動；找不到大圖的遊戲照舊用小封面。
 *
 *   node tools/room3d/fetch-large-covers.mjs                補上還沒有的
 *   node tools/room3d/fetch-large-covers.mjs --all          全部重做
 *   node tools/room3d/fetch-large-covers.mjs --cache <資料夾>  指定原圖暫存的位置
 *
 * 大圖從哪裡來：下面 BOX 表指定的 libretro 盒圖 → 沒有列到的，用小封面當初記錄的原圖。
 * 每一張都會和小封面逐格比對，不像、或沒有大到 1.5 倍以上就不採用，所以來源日後換圖也不會拿到別的封面。
 * 新增遊戲：先照原本的流程做好小封面；若記錄的原圖不夠大，再到 github.com/libretro-thumbnails 找同一張，加進 BOX。
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const root = new URL('../../public/', import.meta.url), out = new URL('assets/covers-large/', root);
const args = process.argv.slice(2), all = args.includes('--all');
const cache = args.includes('--cache') ? args[args.indexOf('--cache') + 1] : fileURLToPath(new URL('../../node_modules/.cache/covers-large', import.meta.url));
const LONG = 640, QUALITY = 80, LEAST_SCORE = 0.85, LEAST_GAIN = 1.5, CREAM = [243, 234, 216];

const REPOS = {
  fc: 'Nintendo_-_Nintendo_Entertainment_System', sfc: 'Nintendo_-_Super_Nintendo_Entertainment_System', n64: 'Nintendo_-_Nintendo_64',
  gb: 'Nintendo_-_Game_Boy', gg: 'Sega_-_Game_Gear', md: 'Sega_-_Mega_Drive_-_Genesis',
  mame: 'MAME', fbneo: 'FBNeo_-_Arcade_Games', neogeo: 'SNK_-_Neo_Geo', dos: 'DOS',
};

/** 小封面本身就是躺著掃描的盒子：大圖順時針轉 90° 擺正。 */
const LYING = new Set(['貓之迷宮(貓咪小鎮).zip', '忍者哈特君(忍者哈得利).zip', '瘋狂賽車.zip', '鳥人戰隊.zip', '方塊2.zip', '热血格斗中文.nes', '热血篮球.nes']);

/** 不採用：來源後來換成另一個版本的封面。 */
const SKIP = new Set(['忍者龍劍傳3.zip']);

/** 只有這些來源可以自動下載；其餘記錄的來源（例如圖片搜尋的縮圖）一律略過。 */
const HOSTS = new Set(['raw.githubusercontent.com', 'upload.wikimedia.org', 'p2.bahamut.com.tw']);

/** 遊戲檔名 → libretro 盒圖（主機/圖名）。只列「記錄的原圖不夠大或已改名」的遊戲。 */
const BOX = {
  '超级玛丽.nes': 'fc/Super Mario Bros. (Japan)[h][FDS to NES]',
  'SuperMarioBros3.nes': 'fc/Super Mario Bros. 3 (1988-10-23)(Nintendo)(JP)[b]',
  '功夫(功夫大師，功夫小子).zip': 'mame/Spartan X (Japan)',
  '大力水手.zip': 'mame/Popeye (revision D)',
  '敲冰塊(艾斯基摩人).zip': 'fc/Ice Climber (Japan)[h][FDS to NES]',
  '氣球戰士(氣球大戰).zip': 'fc/Balloon Fight (Japan) (En) (GameCube Edition)',
  '馬戲團.zip': 'mame/Circus Charlie (Centuri)',
  '南極大冒險.zip': 'fc/Kekkyoku Nankyoku Daibouken (Japan) (Rev 1)',
  '打磚塊.zip': 'fc/Arkanoid (Japan)',
  '打磚塊2.zip': 'fc/Arkanoid II (Japan)',
  '薩爾達傳說.zip': 'fc/Legend of Zelda, The (USA)',
  '七寶奇謀2.zip': 'fc/Goonies II, The (USA)',
  '機器貓小叮噹冒險.zip': 'fc/Doraemon (Japan) (Rev A)',
  '魂斗罗1代无限人散弹枪.nes': 'fc/Contra (USA)',
  '坦克大戰(打坦克，Battle City).zip': 'fc/Battle City (Japan)',
  '冒险岛1.nes': 'fc/Adventure Island (USA)',
  '冒险岛1无敌版.nes': 'fc/Adventure Island (USA)',
  '冒险岛2无限人.nes': 'fc/Adventure Island II (1991-02)(Hudson)(US)[b]',
  '冒险岛3无限人出来就有恐龙可以骑.nes': 'fc/Adventure Island 3 (USA)',
  '高橋名人的冒險島4.zip': 'fc/Takahashi Meijin no Bouken Jima IV (Japan)',
  '雙截龍2.zip': 'fbneo/Double Dragon II_ The Revenge (Japan)',
  '雙截龍3.zip': 'fc/Double Dragon III - The Sacred Stones (USA)',
  '双截龙3.nes': 'fc/Double Dragon III - The Sacred Stones (USA)',
  '惡魔城日版.zip': 'fc/Castlevania (PlayChoice-10)',
  '惡魔城傳說(惡魔城3日版).zip': 'fc/Akumajou Densetsu (Japan) (Virtual Console)',
  '魔界村.zip': "fbneo/Ghosts'n Goblins (World_ set 1)",
  '忍者蛙(戰鬥蛙).zip': 'fc/Battletoads (USA)',
  '超惑星戰記(超行星戰記).zip': 'fc/Chou-Wakusei Senki - MetaFight (Japan) (En) (Virtual Console)',
  '大力工頭-阿源君.zip': 'fc/Daiku no Gen San (Japan)',
  '影子傳說.zip': 'fbneo/The Legend of Kage (bootleg set 3)',
  '米老鼠.zip': 'fc/Mickey Mousecapade (USA)',
  '火之鳥鳳凰篇-我王之冒險.zip': 'fc/Hinotori Houou Hen - Gaou no Bouken (Japan)',
  '迷宫组曲.nes': "fc/Milon's Secret Castle (1988-09)(Hudson)(US)[h Mindrape & EFX][iNES title]",
  '圣铃传说.nes': 'fc/Seirei Densetsu Lickle (Japan)',
  '沙羅曼蛇.zip': 'fbneo/Salamander (version D)',
  '1942.zip': 'mame/1942 (Revision B)',
  '1943.zip': 'fc/1943 (Japan)',
  '鐵板陣(太空戰機).zip': 'fc/Xevious (Japan)',
  '火鳳凰.zip': 'fc/Exerion (Japan)',
  '兵蜂3.zip': 'fc/TwinBee 3 - Poko Poko Daimaou (Japan) (Sample)',
  '最終幻想(太空戰士).zip': 'fc/Final Fantasy (1987-12-18)(Square)(JP)[b]',
  '最終幻想2(太空戰士2).zip': 'fc/Final Fantasy II (1988-12-17)(Square)(JP)[b]',
  '最終幻想3(太空戰士3).zip': 'fc/Final Fantasy III (1990-04-27)(Square)(JP)[b]',
  '勇者鬥惡龍2.zip': 'fc/Dragon Quest II - Akuryou no Kamigami (Japan)',
  '勇者鬥惡龍3.zip': 'fc/Dragon Quest III - Soshite Densetsu e... (Japan) (Rev 1)',
  '勇者鬥惡龍4.zip': 'fc/Dragon Quest IV - Michibikareshi Monotachi (Japan) (Rev 1)',
  '吞食天地.zip': 'fc/Tenchi wo Kurau (Japan)',
  '热血物语中文版.nes': 'fc/Downtown - Nekketsu Monogatari (Japan)[h][enlarged rom]',
  '熱血時代劇(熱血道中記).zip': 'fc/Downtown Special - Kunio-kun no Jidaigeki Dayo Zenin Shuugou! (1991-07-26)(Technos Japan)(JP)[b]',
  'Zombie Hunter (Japan).nes': 'fc/Zombie Hunter (Japan)',
  '36計(中文).zip': 'fc/Dragon Ball - Shen Long no Nazo (Japan)',
  '幽游白書-爆斗暗黑武術會.zip': 'fc/Datach - Yuu Yuu Hakusho - Bakutou Ankoku Bujutsu Kai (Japan)',
  '幽游白書-魔界最強列傳.zip': 'md/Yu Yu Hakusho - Makyou Toitsusen (Japan)',
  '棒球.zip': 'fc/Baseball (USA) (Intellivision)',
  '洛克人.zip': 'fc/Rockman (Japan) (En)',
  '洛克人2.zip': 'fc/Rockman 2 (Japan) (Capcom Town)',
  '洛克人3.zip': 'fc/Rockman 3 - Dr. Wily no Saigo! (Japan) (Virtual Console)',
  '洛克人4.zip': 'fc/Rockman 4 - Aratanaru Yabou!! (Japan) (Rev 1)',
  '洛克人5.zip': 'fc/Rockman 5 - Blues no Wana! (1992-12-04)(Capcom)(JP)[b]',
  '洛克人6.zip': 'fc/Rockman 6 - Shijou Saidai no Tatakai!! (Japan)',
  'Super Mario Land 2 - 6 Golden Coins (USA, Europe) (Rev 2).gb': 'gb/Super Mario Land 2 - 6 Golden Coins (USA, Europe)',
  '5d049351ad7a1b6f4d9dd1cacfaf8be0a53be23e5a85d6fd0ef3d119d442892d.gb.zip': 'gb/Pocket Monsters - Pikachu (Japan) (SGB Enhanced)',
  '圣剑传说(简)(v1.1)(RangerMarsh)(4Mb).gb': 'gb/Final Fantasy Adventure (USA)',
  'Ninku (Japan) [T-En by Some Good Shit Translations v0.1] [i].gg': 'gg/Ninku Gaiden - Hiroyuki Daikatsugeki (Japan)',
  'Battletoads (U) [a1].gg': 'fc/Battletoads (USA)',
  'Legend of Illusion Starring Mickey Mouse (J).gg': 'gg/Legend of Illusion Starring Mickey Mouse (USA, Europe)',
  'Sonic Drift 2 (World).gg': 'gg/Sonic Drift 2 (Japan)[b2]',
  'Aladdin (USA).zip': 'md/Aladdin (USA)',
  'Golden Axe III (Japan).zip': 'md/Golden Axe III (Japan) (En)',
  "Michael Jackson's Moonwalker (World).zip": "md/Michael Jackson's Moonwalker (Japan, USA) (En)",
  'Sonic & Knuckles + Sonic The Hedgehog 3 (World).zip': 'md/Sonic _ Knuckles + Sonic The Hedgehog 3 (USA)',
  'Streets of Rage 2 (USA).zip': 'md/Streets of Rage 2 (USA)',
  '30d2.zip': 'md/Shining in the Darkness (Japan)',
  '光明與黑暗諸神遺產.zip': 'md/Shining Force - Kamigami no Isan (Japan)',
  '光明與黑暗古代封印.zip': 'md/Shining Force II - Inishie no Fuuin (Japan) (Switch Online)',
  'Super Mario World (USA).sfc': 'sfc/Super Mario World - Super Mario Bros. 4 (Japan)',
  'Super Mario Kart (Japan).zip': 'sfc/Super Mario Kart (Japan)',
  '0076 - 超級瑪莉歐大集合 (簡)(少量漢化)(王瀟亮).SMC': 'sfc/Super Mario All-Stars (USA)',
  'Super Mario RPG (Japan).zip': 'sfc/Super Mario RPG - Legend of the Seven Stars (USA)',
  'Donkey Kong Country (USA) (Rev 1).sfc': 'sfc/Super Donkey Kong (Japan)',
  'Rockman X (Japan).sfc': 'sfc/Mega Man X (USA)',
  'Mega Man X2 (USA).sfc': 'sfc/Mega Man X2 (USA)',
  'Mega Man X3 (USA).sfc': 'sfc/Mega Man X3 (USA)',
  '0039 - 最終幻想5 (繁)(V2.0)(Boco等).zip': 'sfc/Final Fantasy V (Japan)',
  '0041 - 最終幻想6 (繁)(V1.1)(日選單)(勇者漢化組).smc': 'sfc/Final Fantasy VI (Japan)',
  '0045 - 超時空之鑰 (繁)(Beta)(Goldegg+Emukim).smc': 'sfc/Chrono Trigger (Japan)',
  '天外魔境_零.smc': 'sfc/Tengai Makyou Zero - Shounen Jump no Shou (Japan)',
  'Secret of Mana (Reborn v2.5).sfc': 'sfc/Seiken Densetsu 2 (Japan)',
  'Seiken Densetsu 3 (Japan).zip': 'sfc/Seiken Densetsu 3 (Japan)',
  '0023 - 勇者鬥惡龍6 (繁)(全劇情漢化)(日選單)(勇者漢化組).zip': 'sfc/Dragon Quest VI - Maboroshi no Daichi (Japan)',
  '0020 - 勇者鬥惡龍3 (繁)(V0.99.2)(精靈製作組).zip': 'fc/Dragon Quest III (Japan)',
  '0050 - 聖火降魔錄3-紋章之謎 (繁)(V1.03)(狼組).zip': 'sfc/Fire Emblem - Monshou no Nazo (Japan) (Rev 1)',
  '0052 - 聖火降魔錄4-聖戰系譜 (簡)(完全漢化第二版)(火花天龍劍).zip': 'sfc/Fire Emblem - Seisen no Keifu (Japan)',
  '0035 - 第3次超級機器人大戰 (繁)(V0.99)(Mszl100等).zip': 'sfc/Dai-3-ji Super Robot Taisen (Japan)',
  '0070 - 第4次超級機器人大戰 (簡)(選單漢化)(following等).SMC': 'sfc/Dai-4-ji Super Robot Taisen (Japan)',
  'Dragon Ball Z - Super Butouden 2 (Japan) (Rev 1).zip': 'sfc/Dragon Ball Z - La Legende Saien (France)',
  'Dragon Ball Z - Super Butouden 3 (Japan).zip': 'sfc/Dragon Ball Z - Super Butouden 3 (Japan)',
  '0026 - 皇家騎士團 (簡)(V0.04a)(無花泥).zip': 'sfc/Tactics Ogre - Let Us Cling Together (Japan)',
  '0027 - 皇家騎士團2 (繁)(Beta2)(Lula).zip': 'sfc/Tactics Ogre - Let Us Cling Together (Japan)',
  'Tales of Phantasia (Japan).zip': 'sfc/Tales of Phantasia (Japan)',
  '0055 - 雷霆任務 (繁)(V1.04)(Chrono+Mankee610).SMC': 'sfc/Front Mission (Japan) (Rev 1)',
  '0064 - 薩爾達傳說 (繁)(部分漢化)(Dark_Link).SMC': 'sfc/Zelda no Densetsu - Kamigami no Triforce (Japan)',
  'Ganbare Goemon 3 - Shishi Juurokubee no Karakuri Manjigatame (Japan) (Sample).zip': 'sfc/Ganbare Goemon 3 - Shishi Juurokubee no Karakuri Manjigatame (Japan)',
  'pacman.zip': 'mame/Pac-Man (Midway)',
  'raiden.zip': 'mame/Raiden (set 1)',
  'ddonpach.zip': 'mame/DoDonPachi (World, 1997 2_ 5 Master Ver.)',
  'ddp2100.zip': 'fbneo/Bee Storm - DoDonPachi II (V100, Japan)',
  'rtype.zip': 'mame/R-Type (World)',
  'parodius.zip': 'fc/Parodius (Europe)[tr zh yuliangmax][v.20051016]',
  'wof.zip': 'mame/Warriors of Fate (World 921002)',
  'dino.zip': 'mame/Cadillacs and Dinosaurs (World 930201)',
  'simpsons.zip': 'dos/Simpsons Arcade Game, The',
  'nbbatman.zip': 'fbneo/Ninja Baseball Bat Man (US)',
  'sf2rb2.zip': "mame/Street Fighter II' - Champion Edition (World 920313)",
  'kof95.zip': "mame/The King of Fighters '95 (NGH-084)",
  'kof96.zip': "mame/The King of Fighters '96 (NGM-214)",
  'kof2000.zip': 'mame/The King of Fighters 2000 (not encrypted)',
  'samsho4.zip': "mame/Samurai Shodown IV - Amakusa's Revenge _ Samurai Spirits - Amakusa Kourin (NGM-222 ~ NGH-222)",
  'samsho5.zip': 'fbneo/Samurai Shodown V _ Samurai Spirits Zero (NGH-2700)',
  'svc.zip': 'neogeo/SNK vs. Capcom - SVC Chaos (NGM-2690)(NGH-2690)',
  'mslug3.zip': 'fbneo/Metal Slug 3 (NGM-2560, earlier)',
  'ms5pcb.zip': 'neogeo/Metal Slug 5 Plus (bootleg)',
  'Legend of Zelda, The - Ocarina of Time.z64': 'n64/Legend of Zelda, The - Ocarina of Time (USA)',
  'Super Mario 64 (USA).z64': 'n64/Super Mario 64 (USA)',
  'Mario Kart 64 (USA).z64': 'n64/Mario Kart 64 (USA)',
  'Mario Tennis.zip': 'n64/Mario Tennis (USA)',
  'Wave Race 64 (U) (V1.1) [!].zip': 'n64/Wave Race 64 - Kawasaki Jet Ski (USA)',};

/** 讀成 RGB 像素（長邊不超過 long），供比對用。 */
async function pixels(input, long = 240) {
  const { width: W, height: H } = await sharp(input, { failOn: 'none' }).metadata();
  const { data, info } = await sharp(input, { failOn: 'none' }).flatten({ background: '#fff' }).resize(long, long, { fit: 'inside', withoutEnlargement: true }).toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });
  return { data, w: info.width, h: info.height, ch: info.channels, W, H };
}

/** 四周的素色邊剝掉後剩下的範圍（0–1）。colour 沒給時只剝接近白色的邊。 */
function inside({ data, w, h, ch }, colour, tolerance) {
  const at = (x, y) => { const i = (y * w + x) * ch; return [data[i], data[i + 1], data[i + 2]]; };
  const edge = colour ?? at(1, 1);
  if (!colour && Math.min(...edge) <= 200) return [0, 0, 1, 1];
  const plain = (n, get) => { let off = 0; for (let i = 0; i < n; i++) if (get(i).some((v, k) => Math.abs(v - edge[k]) > tolerance)) off++; return off <= n * 0.03; };
  let x0 = 0, x1 = w, y0 = 0, y1 = h;
  while (y0 < h * 0.45 && plain(w, (i) => at(i, y0))) y0++;
  while (y1 > h * 0.55 && plain(w, (i) => at(i, y1 - 1))) y1--;
  while (x0 < w * 0.45 && plain(y1 - y0, (i) => at(x0, y0 + i))) x0++;
  while (x1 > w * 0.55 && plain(y1 - y0, (i) => at(x1 - 1, y0 + i))) x1--;
  return [x0 / w, y0 / h, x1 / w, y1 / h];
}

/** 剝掉的白邊旁邊仍然大半是白的：那是圖案的留白，不是掃描的邊。 */
function whiteBeside({ data, w, h, ch }, art, side) {
  const across = side % 2 === 0, x0 = Math.floor(art[0] * w), x1 = Math.ceil(art[2] * w), y0 = Math.floor(art[1] * h), y1 = Math.ceil(art[3] * h), depth = Math.max(3, Math.round((across ? w : h) * 0.03));
  let white = 0, count = 0;
  for (let d = 1; d <= depth; d++) for (let i = across ? y0 : x0; i < (across ? y1 : x1); i++) {
    const x = across ? (side === 0 ? x0 + d : x1 - 1 - d) : i, y = across ? i : (side === 1 ? y0 + d : y1 - 1 - d), p = (y * w + x) * ch;
    if (Math.min(data[p], data[p + 1], data[p + 2]) > 215) white++;
    count++;
  }
  return white > count * 0.5;
}

const GRID = 36;
/** 把圖的某個範圍縮成 36×36 格的亮度。 */
function grid({ data, w, h, ch }, [x0, y0, x1, y1]) {
  const cells = new Float32Array(GRID * GRID);
  for (let j = 0; j < GRID; j++) for (let i = 0; i < GRID; i++) for (const [du, dv] of [[0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75]]) {
    const x = Math.min(w - 1, Math.max(0, (x0 + (x1 - x0) * (i + du) / GRID) * w - 0.5)), y = Math.min(h - 1, Math.max(0, (y0 + (y1 - y0) * (j + dv) / GRID) * h - 0.5));
    const xa = Math.floor(x), ya = Math.floor(y), xb = Math.min(w - 1, xa + 1), yb = Math.min(h - 1, ya + 1), fx = x - xa, fy = y - ya;
    const lum = (X, Y) => { const p = (Y * w + X) * ch; return data[p] * 0.299 + data[p + 1] * 0.587 + data[p + 2] * 0.114; };
    cells[j * GRID + i] += ((lum(xa, ya) * (1 - fx) + lum(xb, ya) * fx) * (1 - fy) + (lum(xa, yb) * (1 - fx) + lum(xb, yb) * fx) * fy) / 4;
  }
  return cells;
}

/** 兩張圖的明暗分布有多像：1 是一模一樣，0 是無關。 */
function likeness(a, b) {
  const spread = (v) => { const mean = v.reduce((s, x) => s + x, 0) / v.length; return [mean, Math.sqrt(v.reduce((s, x) => s + (x - mean) ** 2, 0) / v.length) || 1]; };
  const [ma, sa] = spread(a), [mb, sb] = spread(b);
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += (a[i] - ma) * (b[i] - mb);
  return sum / a.length / sa / sb;
}

/** 兩邊的範圍各自往內縮，找出最像的對應（不同次掃描的裁切多少會差一點）。 */
function align(small, smallArt, big, bigArt) {
  const a = [...smallArt], b = [...bigArt];
  let score = likeness(grid(small, a), grid(big, b));
  for (const step of [0.06, 0.03, 0.015, 0.0075]) for (let round = 0; round < 3; round++) {
    let moved = false;
    for (const [rect, limit] of [[b, bigArt], [a, smallArt]]) for (let side = 0; side < 4; side++) for (const direction of [1, -1]) {
      const span = side % 2 ? bigArt[3] - bigArt[1] : bigArt[2] - bigArt[0], old = rect[side], next = old + (side < 2 ? 1 : -1) * direction * step * span;
      const inward = (next - limit[side]) * (side < 2 ? 1 : -1);
      if (inward < -1e-6 || inward > 0.3 * span) continue;
      rect[side] = next;
      const value = likeness(grid(small, a), grid(big, b));
      if (value > score + 0.0008) { score = value; moved = true; } else rect[side] = old;
    }
    if (!moved) break;
  }
  return { score, a, b };
}

const box = (id) => { const at = id.indexOf('/'); return `https://raw.githubusercontent.com/libretro-thumbnails/${REPOS[id.slice(0, at)]}/master/Named_Boxarts/${encodeURIComponent(`${id.slice(at + 1)}.png`)}`; };

/** 記錄的來源常常是縮圖網址：去掉追蹤參數，維基的縮圖換回原始檔。 */
function recorded(source) {
  const url = new URL(source);
  url.search = '';
  if (url.pathname.includes('/thumb/')) url.pathname = url.pathname.replace('/thumb/', '/').replace(/\/[^/]+$/, '');
  return HOSTS.has(url.hostname) ? url.href : null;
}

let turn = Promise.resolve();
/** 維基對連續下載很敏感：排隊一張一張來。 */
const inLine = (work) => { const mine = turn.then(work); turn = mine.catch(() => {}).then(() => new Promise((go) => setTimeout(go, 700))); return mine; };

function download(url) {
  const file = `${cache}/${createHash('sha1').update(url).digest('hex').slice(0, 20)}`;
  if (existsSync(file)) return readFileSync(file);
  return url.includes('wikimedia.org') ? inLine(() => fetchTo(file, url)) : fetchTo(file, url);
}

async function fetchTo(file, url) {
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(url, { headers: { 'User-Agent': 'cover-fetch/1.0', Accept: 'image/*' }, signal: AbortSignal.timeout(30000) });
    if ((response.status === 429 || response.status >= 500) && attempt < 5) {
      await new Promise((go) => setTimeout(go, Math.min(60, Number(response.headers.get('retry-after')) || 3 * (attempt + 1)) * 1000));
      continue;
    }
    if (!response.ok) throw new Error(`下載失敗（${response.status}）`);
    const bytes = Buffer.from(await response.arrayBuffer());
    writeFileSync(file, bytes);
    return bytes;
  }
}

/** 做出一張大封面；不合用時丟出原因。 */
async function make(rom, info, name) {
  if (SKIP.has(rom)) throw new Error('來源已換成另一個版本');
  const url = BOX[rom] ? box(BOX[rom]) : info.coverImageSource && recorded(info.coverImageSource);
  if (!url) throw new Error('沒有可以自動下載的來源');
  const source = await download(url), small = await pixels(fileURLToPath(new URL(info.cover, root))), big = await pixels(source);
  const smallArt = inside(small, CREAM, 14), bigArt = inside(big, null, 26), { score, a, b } = align(small, smallArt, big, bigArt);
  const size = (rect, image) => [(rect[2] - rect[0]) * image.W, (rect[3] - rect[1]) * image.H], [sw, sh] = size(a, small), [bw, bh] = size(b, big), gain = bw * bh / (sw * sh);
  if (score < LEAST_SCORE) throw new Error(`和小封面不像（${score.toFixed(2)}）`);
  if (gain < LEAST_GAIN) throw new Error(`沒有大多少（${gain.toFixed(2)} 倍）`);

  // 裁成和小封面相同的範圍，再去掉掃描的白邊；圖案本身就是白底的，留白要留著。
  const range = [0, 1, 2, 3].map((side) => {
    const lo = side % 2, scale = (b[lo + 2] - b[lo]) / (a[lo + 2] - a[lo]), same = b[lo] + (smallArt[side] - a[lo]) * scale;
    const edge = whiteBeside(big, bigArt, side) ? (side < 2 ? 0 : 1) : bigArt[side];
    return side < 2 ? Math.max(edge, same) : Math.min(edge, same);
  });
  const crop = { left: Math.ceil(range[0] * big.W) + 1, top: Math.ceil(range[1] * big.H) + 1 };
  crop.width = Math.floor(range[2] * big.W) - 1 - crop.left;
  crop.height = Math.floor(range[3] * big.H) - 1 - crop.top;
  // 有一批掃描圖被壓成固定比例：照小封面的比例還原，只縮不放。
  let [w, h] = [crop.width, crop.height];
  const ratio = (sw / bw) / (sh / bh);
  if (Math.abs(ratio - 1) > 0.015 && Math.abs(ratio - 1) < 0.12) { if (ratio > 1) h = Math.round(h / ratio); else w = Math.round(w * ratio); }
  const fit = Math.min(1, LONG / Math.max(w, h));
  [w, h] = [Math.round(w * fit), Math.round(h * fit)];
  const art = await sharp(source, { failOn: 'none' }).flatten({ background: '#fff' }).extract(crop).resize(w, h, { fit: 'fill', kernel: 'lanczos3' }).toBuffer();
  const lying = LYING.has(rom);
  const done = await sharp(lying ? await sharp(art).rotate(90).toBuffer() : art).webp({ quality: QUALITY, effort: 6, smartSubsample: true }).toFile(fileURLToPath(new URL(name, out)));
  return { file: name, w: done.width, h: done.height, ...(lying ? { turned: 90 } : {}), bytes: done.size, score, gain };
}

mkdirSync(out, { recursive: true });
mkdirSync(cache, { recursive: true });
const listFile = new URL('list.json', out);
const before = existsSync(listFile) ? JSON.parse(readFileSync(listFile, 'utf8')).covers : {};
const { games } = JSON.parse(readFileSync(new URL('game-metadata.json', root), 'utf8'));
const { roms } = JSON.parse(readFileSync(new URL('roms.json', root), 'utf8'));
const covers = {}, skipped = [], queue = roms.filter((rom) => games[rom.file]?.cover);
let made = 0, bytes = 0;
await Promise.all(Array.from({ length: 6 }, async () => {
  for (let rom = queue.shift(); rom; rom = queue.shift()) {
    const info = games[rom.file], name = info.cover.split('/').pop().replace(/\.\w+$/, '.webp');
    if (!all && before[info.cover] && existsSync(new URL(name, out))) { covers[info.cover] = before[info.cover]; continue; }
    try {
      const { bytes: size, score, gain, ...entry } = await make(rom.file, info, name);
      covers[info.cover] = entry;
      made++;
      bytes += size;
      if (args.includes('--verbose')) console.log(`${rom.system}　${rom.name}　${entry.w}×${entry.h}　${Math.round(size / 1024)} KB　相似 ${score.toFixed(2)}　${gain.toFixed(1)} 倍`);
    } catch (error) { skipped.push(`${rom.system}　${rom.name}：${error.message}`); }
  }
}));
writeFileSync(listFile, `${JSON.stringify({ covers: Object.fromEntries(Object.entries(covers).sort(([a], [b]) => (a < b ? -1 : 1))) }, null, 1)}\n`);
const kept = new Set(Object.values(covers).map((entry) => entry.file)), extra = readdirSync(out).filter((file) => file.endsWith('.webp') && !kept.has(file));
console.log(`大封面 ${kept.size} 張（這次新做 ${made} 張，${(bytes / 1048576).toFixed(1)} MB）`);
if (skipped.length) console.log(`沿用小封面 ${skipped.length} 款：\n  ${skipped.sort().join('\n  ')}`);
if (extra.length) console.log(`清單以外的舊檔，可以刪掉：${extra.join('、')}`);
