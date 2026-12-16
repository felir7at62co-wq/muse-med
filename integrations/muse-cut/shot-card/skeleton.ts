// The card's own markup, put into the frame before any other part of the card looks for its elements. It is the card of the
// 12-15 demo (给主人看/正式逐镜剪辑卡-20261215) without the chat around it: the chat draws Muse's words in a bubble of their own.
import { icon } from './util.ts'

const button = (id: string, name: string, label: string, extra = ''): string =>
  `<button class="btn" id="${id}" type="button" title="${label}"${extra}>${icon(name)}<span>${label}</span></button>`

const MARKUP = `<section class="card" aria-label="剪辑">
  <header class="top">
    <h1><span id="title"></span><span id="episodes" class="eps" hidden></span> <span id="selectionCount" class="selection-count" hidden></span></h1>
    <div class="group">
      <button class="btn icon" id="undo" type="button" aria-label="撤销" title="撤销">${icon('undo')}</button>
      <button class="btn icon" id="redo" type="button" aria-label="重做" title="重做">${icon('redo')}</button>
    </div>
  </header>
  <div class="view" id="view">
    <div class="pics">
      <div class="pic old" id="old" hidden><video playsinline muted preload="auto"></video><span class="badge used" id="oldNo"></span></div>
      <div class="pic main" id="pic">
        <video class="seq" playsinline preload="auto"></video><video class="seq" playsinline preload="auto"></video><video class="look" playsinline preload="auto"></video>
        <span class="badge" id="lookNo" hidden></span>
        <button class="out" id="out" type="button" aria-label="回到剪辑" title="回到剪辑" hidden>${icon('close')}</button>
      </div>
    </div>
    <div class="shelf" id="shelf" role="listbox" aria-label="这个镜头的各版" hidden></div>
  </div>
  <div class="tools" role="toolbar" aria-label="剪辑">
    <div class="group leading">
      <span class="clock"><b id="now">0:00.0</b> / <span id="total">0:00.0</span></span>
      <button class="playing" id="play" type="button" aria-label="播放全片"></button>
      <button class="btn multi" id="multi" type="button" aria-pressed="false" title="选择多个镜头">多选</button>
    </div>
    <div class="group edit-actions">
      ${button('split', 'split', '分割')}
      ${button('join', 'join', '合并')}
      ${button('remove', 'remove', '删除')}
      ${button('mute', 'mute', '静音', ' aria-pressed="false"')}
    </div>
    <div class="group request-actions">
      <button class="pill black" id="cite" type="button">引用</button>
      <button class="pill white" id="again" type="button">再出一版</button>
    </div>
    <div class="side">
      <button class="btn" id="compare" type="button" aria-pressed="false" hidden>${icon('compare')}<span>对比</span></button>
      <button class="btn use" id="adopt" type="button" hidden>${icon('check')}<span>采用</span></button>
    </div>
  </div>
  <p id="generationIssue" class="generation-issue" role="status" hidden></p>
  <div class="strip" id="strip">
    <div class="lane" id="lane">
      <div class="ruler" id="ruler" role="slider" tabindex="0" aria-label="播放定位" aria-valuemin="0" aria-valuemax="0" aria-valuenow="0"></div>
      <div class="track" id="track" role="listbox" aria-multiselectable="true" aria-label="镜头"></div>
      <div class="marks" id="marks"></div>
      <div class="head" id="head"></div>
    </div>
  </div>
  <div class="sr" id="say" role="status" aria-live="polite"></div>
</section>`

/** The element the card is drawn in: the frame's `#root`, which the chat writes, else the page itself. */
export const root: HTMLElement = document.getElementById('root') ?? document.body
root.innerHTML = MARKUP
