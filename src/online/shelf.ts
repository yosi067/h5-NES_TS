/**
 * 大廳的「朋友」書架：誰在線上、在玩什麼、誰卡關了；右邊是自己的帳號。
 */
import { getRomCatalogEntry, getRomCoverUrl } from '../catalog/machines';
import { escapeHtml } from '../ui/html';
import { type Actions, cloudText, type Parts } from './actions';
import { titleOf } from './play';

interface Chip { system: string; cover: string; name: string; about: string; hot: boolean; run(): void }

const coverOf = (file: string): string => { const url = getRomCoverUrl(getRomCatalogEntry(file)); return url ? `<img src="${escapeHtml(url)}" alt="" loading="lazy" decoding="async">` : ''; };

function chips({ party, help }: Parts, actions: Actions): Chip[] {
  const picture = (url: string): string => `<img class="is-screen" src="${escapeHtml(url)}" alt="">`;
  const friends = party.friends.filter(({ id }) => id !== party.me?.id).sort((a, b) => Number(b.open) - Number(a.open) || Number(Boolean(b.game)) - Number(Boolean(a.game)));
  return [
    ...help.answers.map((moment) => ({ system: 'help', cover: picture(moment.picture), name: `${moment.name} 幫你過了`, about: titleOf(moment.file), hot: true, run: () => actions.openMoment(moment) })),
    ...friends.map((friend) => ({
      system: friend.game?.system ?? 'none', cover: friend.game ? coverOf(friend.game.file) : `<b>${escapeHtml([...friend.name][0] ?? '')}</b>`,
      name: friend.name, about: friend.game ? friend.game.title : '在大廳', hot: friend.open, run: () => actions.openFriend(friend),
    })),
    ...help.calls.map((moment) => ({ system: 'help', cover: picture(moment.picture), name: `${moment.name} 卡關了`, about: titleOf(moment.file), hot: false, run: () => actions.openMoment(moment) })),
    ...help.mine.filter(({ id }) => !help.answers.some(({ parent }) => parent === id)).map((moment) => ({ system: 'help', cover: picture(moment.picture), name: '等人幫你過', about: titleOf(moment.file), hot: false, run: () => actions.openMoment(moment) })),
  ];
}

export function renderShelf(parts: Parts, actions: Actions): void {
  const root = document.querySelector<HTMLElement>('.lobby-tools'), { party, cloud } = parts;
  if (!root) return;
  let shelf = root.querySelector<HTMLElement>('.online-shelf');
  if (!shelf) {
    shelf = document.createElement('div');
    shelf.className = 'lobby-shelf online-shelf';
    shelf.dataset.shelf = 'friends';
    root.prepend(shelf);
  }
  const list = chips(parts, actions), { me } = party, { error, busy } = cloud.state;
  const html = `
    <div class="lobby-shelf-head">
      <span class="lobby-shelf-title">朋友</span>
      <button type="button" class="online-me" title="${escapeHtml(cloudText(cloud))}"><i class="${error ? 'is-off' : busy ? 'is-busy' : ''}" aria-hidden="true"></i>${escapeHtml(me?.name ?? '連線中…')}</button>
    </div>
    ${list.length ? `<div class="lobby-shelf-row">${list.map(({ system, cover, name, about, hot }) => `
      <button type="button" class="lobby-chip online-chip${hot ? ' is-hot' : ''}" data-system="${escapeHtml(system)}">
        <span class="lobby-chip-cover">${cover}</span>
        <span class="lobby-chip-name">${escapeHtml(name)}<small>${escapeHtml(about)}</small></span>
      </button>`).join('')}</div>` : '<p class="online-empty">現在沒有朋友在線上</p>'}`;
  if (shelf.dataset.html === html) return;
  const row = shelf.querySelector('.lobby-shelf-row')?.scrollLeft ?? 0;
  shelf.dataset.html = html;
  shelf.innerHTML = html;
  shelf.querySelector('.online-me')!.addEventListener('click', () => actions.openAccount());
  shelf.querySelectorAll('.online-chip').forEach((node, i) => {
    node.addEventListener('click', () => list[i].run());
    node.querySelector('img')?.addEventListener('error', (event) => (event.target as Element).remove());
  });
  shelf.querySelector('.lobby-shelf-row')?.scrollTo({ left: row });
}
