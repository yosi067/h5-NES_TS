/**
 * 遊戲選單裡的「和朋友一起」。手機的 ☰ 和電腦的抽屜各有一份，位置是 tools-panel.ts 留好的。
 */
import { runtime } from '../app/runtime';
import { type Actions, closeMenus, cloudText, type Parts } from './actions';
import { emojiButtons } from './hud';
import { canPlay, canWatch, currentGame } from './play';

function button(label: string, run: () => unknown, kind = ''): HTMLButtonElement {
  const node = document.createElement('button');
  node.type = 'button';
  node.className = `stage-action ${kind}`.trim();
  node.textContent = label;
  node.addEventListener('click', () => {
    node.disabled = true;
    void Promise.resolve(run()).finally(() => { node.disabled = false; });
  });
  return node;
}

function line(text: string, className = 'tools-tip'): HTMLElement {
  const node = document.createElement('p');
  node.className = className;
  node.textContent = text;
  return node;
}

/** 房間裡有誰、連線快不快。 */
function whoIsHere({ party }: Parts): string {
  const { room, hosting, path } = party;
  if (!room) return '';
  const others = room.members.filter(({ slot, role }) => slot !== room.slot && role !== 'pad');
  const names = (role: string): string => others.filter((member) => member.role === role).map(({ name }) => name).join('、');
  const playing = names('play'), watching = names('watch');
  const text = hosting
    ? [playing && `${playing} 是 2P`, watching && `${watching} 在看`].filter(Boolean).join('，') || '還沒有人來'
    : `${party.nameOf(0)} 的房間${room.role === 'play' ? '，你是 2P' : '，你在看'}`;
  return `房間 ${room.code}：${text}${path?.ms != null ? `（${path.direct ? '直接連線' : '經過伺服器'} ${path.ms} 毫秒）` : ''}`;
}

function content(parts: Parts, actions: Actions): HTMLElement[] {
  const { party, help } = parts, game = currentGame(), { room, hosting } = party, heading = document.createElement('h3');
  heading.className = 'stage-heading';
  heading.textContent = '和朋友一起';
  if (!game) return [heading, line('從裝置選的檔案不在架上，不能和朋友一起玩')];
  const group = document.createElement('div');
  group.className = 'stage-group';
  if (help.helping) {
    return [heading, button(`✅ 過了，交給 ${help.helping.name}`, () => actions.askHelp(), 'stage-action-primary tools-share'), line('這是朋友的進度，不會動到你的存檔')];
  }
  const nodes: HTMLElement[] = [heading];
  if (room) {
    nodes.push(line(whoIsHere(parts), 'online-room'));
    if (room.members.some(({ slot, role }) => slot !== room.slot && role !== 'pad')) nodes.push(emojiButtons((emoji) => { closeMenus(); party.react(emoji); }));
  }
  if (!room || hosting) {
    if (canWatch(game.system)) nodes.push(button(room ? '👥 再找朋友來' : canPlay(game.system) ? '👥 找朋友一起玩' : '👀 讓朋友看我玩', () => actions.invite(), 'tools-share'));
    group.append(button('📱 手機當手把', () => actions.usePhone()), button('🔗 分享遊戲', () => actions.share()));
    if (help.canAsk) group.append(button('🆘 幫我過這關', () => actions.askHelp()));
    group.append(button('☁️ 以前的進度', () => actions.showHistory()));
    nodes.push(group);
  }
  if (room) nodes.push(button('離開房間', () => { closeMenus(); party.leave(); }, 'stage-action-danger tools-share'));
  return nodes;
}

export function renderPanels(parts: Parts, actions: Actions): void {
  const { party, help, cloud } = parts, { room } = party;
  const state = JSON.stringify([runtime.gameSessionActive && runtime.currentCatalogFile, help.canAsk, help.helping?.id, room && [room.code, room.role, room.game.file, room.members], party.path, cloudText(cloud)]);
  for (const box of document.querySelectorAll<HTMLElement>('.online-panel')) {
    if (box.dataset.state === state) continue;
    box.dataset.state = state;
    box.replaceChildren(...content(parts, actions));
  }
}
